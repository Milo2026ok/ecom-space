"""Local regression suite. Requires Python 3.10+, Playwright and Edge (or --channel chromium).
After npm run build, run npm run test:journeys. Build shapes:
- static: no PUBLIC_* API env; run with no flags, or --payment-only/--online when main payment/unlock is configured.
- manual store: PUBLIC_STORE_API_BASE configured, PUBLIC_STORE_ONLINE_ENABLED=false/absent; pass --store-api.
- online store: PUBLIC_STORE_API_BASE + PUBLIC_STORE_ONLINE_ENABLED=true; pass --store-online
  (add --no-main-payment when the build has no PUBLIC_PAYMENT_API_BASE).
When PUBLIC_STORE_API_BASE / PUBLIC_PAYMENT_API_BASE are distinct (different origins or path prefixes),
pass --store-api-prefix / --payment-api-prefix to assert store and main calls hit their own base.
All HTTP responses come from dist or fixtures, including redirects.
"""
import argparse
import base64
import json
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

HOST = 'http://127.0.0.1'
CONTACT = 'zhangfacai_ecom'
TOKEN = 'TEST' * 12
PROMO_KEY = 'ecom_space_eb24_start'
PAY_ORDERS_KEY = 'ecom_space_pay_orders_v1'
STORE = 'ecom_space_store_orders_v2'
PRICES = {'pro-lifetime': 99, 'pro-annual': 199, 'pro-lifetime-regular': 299, 'store-pro': 29}
STORE_AMOUNTS = {'store-pro': 29, 'chatgpt-plus': 168, 'claude-pro': 180, 'cursor-pro': 140, 'cloud-api': 129}
STORE_MEMBER_AMOUNTS = {'chatgpt-plus': 138, 'claude-pro': 148, 'cursor-pro': 118, 'cloud-api': 99}
DEVICES = {'desktop': (1440, 900), 'mobile': (390, 844)}
MODAL = '#pro-unlock-modal'
CARD = '#pay-status-card'
CHECKOUT = '#checkout-modal'
BUY = '[data-buy-product=chatgpt-plus]'
GATE = '[data-open-pro-activate=activate]'
PLAN = '[data-pro-plan=early-bird]'
YEAR = '[data-pro-plan=yearly]'
NEUTRAL_CTA = '查看会员方案 →'
NEUTRAL_STRIP = '会员方案与当前价格'
FIRST_PAINT_SAMPLER = r"""
(() => {
  window.__firstPaintLog = [];
  window.__firstPaintFrames = 0;
  const interesting = /早鸟|倒计时|剩余时间/;
  const take = () => {
    window.__firstPaintFrames += 1;
    const ctaEl = document.querySelector('.top-strip-cta');
    const stripEl = document.querySelector('.top-strip');
    if (ctaEl && stripEl) {
      const rect = ctaEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const attrs = [];
        for (const el of document.querySelectorAll('[aria-label],[title]')) {
          for (const name of ['aria-label', 'title']) {
            const value = el.getAttribute(name);
            if (value && interesting.test(value)) attrs.push(name + '=' + value);
          }
        }
        attrs.sort();
        const liveEl = stripEl.querySelector('[data-promo-live]');
        const liveRect = liveEl ? liveEl.getBoundingClientRect() : null;
        const live = !!(liveRect && liveRect.width > 0 && liveRect.height > 0);
        const badgeEl = document.querySelector('[data-dock-header]');
        const badgeRect = badgeEl ? badgeEl.getBoundingClientRect() : null;
        const badge = !!(badgeRect && badgeRect.width > 0 && badgeRect.height > 0);
        const state = {
          ms: Math.round(performance.now()),
          cta: ctaEl.innerText.trim(),
          strip: stripEl.innerText.trim(),
          attrs,
          live,
          badge,
        };
        const signature = JSON.stringify([state.cta, state.strip, state.attrs, state.live, state.badge]);
        const log = window.__firstPaintLog;
        if (!log.length || log[log.length - 1].signature !== signature) {
          log.push({ ...state, signature });
        }
      }
    }
    if (performance.now() < 9000) requestAnimationFrame(take);
  };
  requestAnimationFrame(take);
})();
"""


class Journey:
    def __init__(self, browser, device, args):
        self.args, self.device, self.browser = args, device, browser
        self.store_api = bool(getattr(args, 'store_api', False) or getattr(args, 'store_online', False))
        self.store_online = bool(getattr(args, 'store_online', False))
        raw_skus = (getattr(args, 'store_online_skus', '') or '').strip()
        if not self.store_online:
            self.store_online_skus = set()
        elif not raw_skus:
            self.store_online_skus = {'store-pro'}
        else:
            self.store_online_skus = {
                s.strip() for s in raw_skus.split(',')
                if s.strip() and s.strip() != '*' and s.strip() not in ('us-apple-gift', 'hk-apple-gift')
            }
        self.store_pro_online = self.sku_online('store-pro')
        self.buy_online = self.sku_online('chatgpt-plus')
        self.payment_api = bool(
            args.online
            or getattr(args, 'payment_only', False)
            or (self.store_online and not getattr(args, 'no_main_payment', False))
        )
        self.unlock_api = bool(args.online)
        def norm_prefix(value):
            value = (value or '').strip().rstrip('/')
            if value and not value.startswith('/'):
                value = '/' + value
            return value
        self.store_api_prefix = norm_prefix(getattr(args, 'store_api_prefix', ''))
        self.payment_api_prefix = norm_prefix(getattr(args, 'payment_api_prefix', ''))
        self.base = '/' + args.base.strip('/') + '/' if args.base.strip('/') else '/'
        self.root = HOST + self.base
        self.errors, self.records, self.requests = [], [], []
        self.responses = {}
        self.wrong_amount = False
        self.store_orders = {}
        self.store_request_ids = {}
        self.store_seq = 0
        self.store_manual_error = False
        self.store_manual_mismatch_amount = None
        self.store_lookup_error = False
        self.store_member_error = False
        self.held_base_routes = []
        self.hold_base_layout = False
        mobile = device == 'mobile'
        w, h = DEVICES[device]
        self.ctx = browser.new_context(
            viewport=dict(width=w, height=h), has_touch=mobile, is_mobile=mobile,
            device_scale_factor=2 if mobile else 1, service_workers='block', locale='zh-CN')
        self.ctx.route('**/*', self.serve)
        # Record clipboard writes in this context only.
        self.ctx.add_init_script("""Object.defineProperty(navigator, 'clipboard', {
           value: {writeText: async value => {window.copied = value}}
        })""")
        self.p = self.ctx.new_page()
        self.p.set_default_timeout(4500)
        self.p.on('pageerror', lambda err: self.errors.append(str(err)))
        self.l = self.p.locator
        self.click = self.p.click

    def serve(self, route):
        req = route.request
        u = urlsplit(req.url)
        if u.netloc.split(':')[0] not in ('127.0.0.1', 'localhost'):
            return route.abort()
        # 商店 API 与主站支付 API 可以使用不同的路径前缀（PUBLIC_STORE_API_BASE / PUBLIC_PAYMENT_API_BASE），
        # 夹具按 /api/... 后缀分发，同时在 requests 中记录真实请求路径供隔离断言。
        api_match = re.match(r'^(/[^/]+)?(/api/.+)$', u.path)
        api_path = api_match.group(2) if api_match else u.path
        api_prefix = api_match.group(1) if api_match and api_match.group(1) else ''
        if api_path == '/api/store/manual':
            assert u.path == self.store_api_prefix + '/api/store/manual', u.path
            body = req.post_data_json
            allowed = {'skuId', 'quantity', 'requestId', 'expectedAmount', 'memberProof'}
            assert isinstance(body, dict) and {'skuId', 'quantity', 'requestId', 'expectedAmount'} <= set(body.keys()) <= allowed, body
            assert isinstance(body['skuId'], str) and body['skuId'], body
            assert type(body['quantity']) is int and 1 <= body['quantity'] <= 20, body
            assert isinstance(body['requestId'], str) and body['requestId'], body
            assert type(body['expectedAmount']) in (int, float) and body['expectedAmount'] > 0, body
            if 'memberProof' in body:
                assert isinstance(body['memberProof'], str) and body['memberProof'], body
            self.requests.append(dict(store_manual=body, path=u.path))
            if self.store_manual_error:
                return route.fulfill(status=500, json=dict(error='订单服务暂时繁忙，请稍后重试', code='INTERNAL_ERROR'))
            if body['requestId'] in self.store_request_ids:
                existing = self.store_orders[self.store_request_ids[body['requestId']]]
                if (
                    existing['skuId'] != body['skuId']
                    or existing['quantity'] != body['quantity']
                    or existing.get('memberProofInput') != body.get('memberProof')
                    or abs(existing['expectedAmount'] - body['expectedAmount']) > 0.005
                ):
                    return route.fulfill(status=409, json=dict(error='requestId 已被其他订单内容占用', code='REQUEST_ID_CONFLICT'))
                return route.fulfill(json=existing['created'])
            sku_id = body['skuId']
            qty = body['quantity']
            member_proof = body.get('memberProof')
            member_priced = False
            if sku_id != 'store-pro' and member_proof:
                proof_order = self.store_proof_order(member_proof)
                if not proof_order or not self.store_member_active(proof_order):
                    return route.fulfill(status=403, json=dict(error='会员凭证无效或已过期', code='INVALID_MEMBER_PROOF'))
                member_priced = True
            prices = STORE_MEMBER_AMOUNTS if member_priced else STORE_AMOUNTS
            computed_amount = prices.get(sku_id, 168) * qty
            assert abs(body['expectedAmount'] - computed_amount) <= 0.005, (body, computed_amount)
            if self.store_manual_mismatch_amount is not None:
                # 模拟服务端未按页面核对金额计价：前端必须拒绝保存/进入下一步并要求重新核对
                self.store_seq += 1
                mismatch_oid = f'SO-MISMATCH-{self.store_seq:04d}'
                return route.fulfill(json=dict(orderId=mismatch_oid, queryToken=TOKEN, amount=self.store_manual_mismatch_amount, status='PENDING'))
            self.store_seq += 1
            oid = f'SO-20261217-{self.store_seq:04d}'
            token = f'QTOKEN-{self.store_seq:04d}-{TOKEN[:8]}'
            amount = computed_amount
            created = dict(orderId=oid, queryToken=token, amount=amount, status='PENDING')
            self.store_orders[oid] = dict(
                orderId=oid, skuId=sku_id, quantity=qty, amount=amount,
                status='PENDING', fulfillmentStatus='UNFULFILLED', queryToken=token,
                memberActive=False, memberPriced=member_priced,
                memberProofInput=member_proof, expectedAmount=body['expectedAmount'], created=created)
            self.store_request_ids[body['requestId']] = oid
            return route.fulfill(json=created)
        if api_path == '/api/store/lookup':
            assert u.path == self.store_api_prefix + '/api/store/lookup', u.path
            body = req.post_data_json
            assert isinstance(body, dict) and set(body.keys()) == {'orderId', 'queryToken'}, body
            assert all(isinstance(body[k], str) and body[k] for k in ('orderId', 'queryToken')), body
            self.requests.append(dict(store_lookup=body, path=u.path))
            if self.store_lookup_error:
                return route.fulfill(status=503, json=dict(error='查询服务暂时不可用，请稍后重试', code='SERVICE_UNAVAILABLE'))
            order = self.store_orders.get(body['orderId'])
            if not order:
                return route.fulfill(status=404, json=dict(error='订单不存在', code='ORDER_NOT_FOUND'))
            if body['queryToken'] != order['queryToken']:
                return route.fulfill(status=403, json=dict(error='查询令牌不正确', code='FORBIDDEN'))
            data = dict(orderId=order['orderId'], skuId=order['skuId'], quantity=order['quantity'],
                        amount=order['amount'], status=order['status'],
                        fulfillmentStatus=order['fulfillmentStatus'])
            if (
                order['skuId'] == 'store-pro'
                and order['status'] in ('PAID', 'REFUNDED')
                and order.get('expiresAt')
            ):
                data['expiresAt'] = order['expiresAt']
            return route.fulfill(json=data)
        if api_path == '/api/store/member':
            assert u.path == self.store_api_prefix + '/api/store/member', u.path
            body = req.post_data_json
            assert isinstance(body, dict), body
            keys = set(body.keys())
            assert keys == {'orderId', 'queryToken'} or keys == {'memberProof'}, body
            self.requests.append(dict(store_member=body, path=u.path))
            if self.store_member_error:
                return route.fulfill(status=500, json=dict(error='年卡核对服务暂时不可用', code='INTERNAL_ERROR'))
            if keys == {'memberProof'}:
                assert isinstance(body['memberProof'], str) and body['memberProof'], body
                order = self.store_proof_order(body['memberProof'])
                if not order:
                    return route.fulfill(status=403, json=dict(error='会员凭证无效或已过期', code='INVALID_MEMBER_PROOF'))
            else:
                assert all(isinstance(body[k], str) and body[k] for k in ('orderId', 'queryToken')), body
                order = self.store_orders.get(body['orderId'])
                if not order:
                    return route.fulfill(status=404, json=dict(error='订单不存在', code='ORDER_NOT_FOUND'))
                if body['queryToken'] != order['queryToken']:
                    return route.fulfill(status=403, json=dict(error='查询令牌不正确', code='FORBIDDEN'))
                if order['skuId'] != 'store-pro':
                    return route.fulfill(status=400, json=dict(error='该订单不是年卡会员订单', code='NOT_MEMBERSHIP_ORDER'))
            data = dict(active=self.store_member_active(order), expiresAt=order.get('expiresAt'))
            return route.fulfill(json=data)
        if api_path == '/api/orders/status':
            oid = parse_qs(u.query)['orderNo'][0]
            status, data = self.responses.get(oid, (404, dict(ok=False, error='订单不存在', code='ORDER_NOT_FOUND')))
            self.requests.append(dict(lookup=oid, http=status, response=data, path=u.path))
            return route.fulfill(status=status, json=data)
        if api_path == '/api/redeem':
            assert req.post_data_json == {'code': 'TEST-CLAIM'}
            self.requests.append(dict(redeem='TEST-CLAIM'))
            return route.fulfill(json=dict(ok=True, maskedCode='TEST-****', planLabel='本地验证样例',
                                           downloads=[dict(title='测试文件', downloadUrl=HOST + '/sample.zip')]))
        if api_path == '/api/orders/create':
            body = req.post_data_json
            sku = body['skuId']
            self.requests.append(dict(create=body, path=u.path))
            assert 'amount' not in body and 'price' not in body
            store_return = self.root + 'store/'
            pay_return = self.root + 'pay/result/'
            assert body['returnUrl'] in (store_return, pay_return), body
            if body['returnUrl'] == store_return:
                # 商店在线下单必须使用商店专用 API 地址，且仅放行白名单内的 SKU
                assert u.path == self.store_api_prefix + '/api/orders/create', u.path
                assert body.get('bizType') == 'store', body
                if self.store_online and sku not in self.store_online_skus:
                    return route.fulfill(status=403, json=dict(ok=False, error='该商品暂不支持在线支付', code='ONLINE_SKU_NOT_CONFIRMED'))
            else:
                # 主站下单必须走主站 PUBLIC_PAYMENT_API_BASE
                assert u.path == self.payment_api_prefix + '/api/orders/create', u.path
            if body.get('memberProof'):
                proof_order = self.store_proof_order(body['memberProof'])
                if not proof_order or not self.store_member_active(proof_order):
                    return route.fulfill(status=403, json=dict(error='会员凭证无效或已过期', code='INVALID_MEMBER_PROOF'))
            if body.get('isStorePro') and sku != 'store-pro' and not body.get('memberProof'):
                return route.fulfill(status=403, json=dict(error='缺少会员凭证', code='MEMBER_PROOF_REQUIRED'))
            qty = body.get('quantity', 1) or 1
            unit = PRICES.get(sku)
            if unit is None:
                if body.get('isStorePro') and sku in STORE_MEMBER_AMOUNTS:
                    unit = STORE_MEMBER_AMOUNTS[sku]
                else:
                    unit = STORE_AMOUNTS.get(sku, 168)
            amount = unit * qty
            order_no = 'LOCAL-' + sku
            resp_amount = 1 if self.wrong_amount else amount
            resp = dict(**body, ok=True, amount=str(resp_amount),
                        skuTitle='本地样例', skuName='本地样例', queryToken=TOKEN, orderNo=order_no,
                        mode='sandbox', status='PENDING', payRedirectUrl=HOST + '/fixture/' + sku)
            self.responses[order_no] = (200, dict(
                ok=True, mode='sandbox', orderNo=order_no, status='PENDING', quantity=qty,
                amount=str(amount), skuTitle='本地样例', bizType=body.get('bizType') or ('store' if sku == 'store-pro' or body['returnUrl'] == store_return else 'membership'),
                skuId=sku, isStorePro=bool(body.get('isStorePro'))))
            if body['returnUrl'] == store_return:
                self.store_orders[order_no] = dict(
                    orderId=order_no, skuId=sku, quantity=qty, amount=amount,
                    status='PENDING', fulfillmentStatus='UNFULFILLED', queryToken=TOKEN,
                    memberActive=False, memberPriced=bool(body.get('isStorePro')),
                    memberProofInput=body.get('memberProof'), created=resp)
            return route.fulfill(json=resp)
        if u.path.startswith('/fixture/'):
            return route.fulfill(content_type='text/plain', body='Local redirect stub')
        path = self.args.dist / u.path.removeprefix(self.base).lstrip('/')
        if path.is_dir():
            path = path / 'index.html'
        if path.is_file() and path.resolve().is_relative_to(self.args.dist.resolve()):
            if (self.hold_base_layout
                    and '/_astro/BaseLayout.' in u.path
                    and u.path.endswith('.js')):
                self.held_base_routes.append((route, str(path.resolve())))
                return
            return route.fulfill(path=path)
        if req.resource_type in ('document', 'script', 'fetch', 'stylesheet'):
            self.errors.append('Unexpected request ' + u.path)
        return route.abort()

    def serve_nojs(self, route):
        u = urlsplit(route.request.url)
        if u.netloc != '127.0.0.1':
            return route.abort()
        path = self.args.dist / u.path.removeprefix(self.base).lstrip('/')
        if path.is_dir():
            path = path / 'index.html'
        if path.is_file() and path.resolve().is_relative_to(self.args.dist.resolve()):
            return route.fulfill(path=path)
        return route.abort()

    def wait_held_base_layout(self):
        deadline = time.monotonic() + 3
        while not self.held_base_routes and time.monotonic() < deadline:
            self.p.wait_for_timeout(30)
        assert self.held_base_routes, 'BaseLayout script request was not intercepted'

    def release_held_base_layout(self):
        self.hold_base_layout = False
        pending, self.held_base_routes = self.held_base_routes, []
        assert pending, 'no held BaseLayout script to release'
        for route, path in pending:
            route.fulfill(path=path)

    def cdp_screenshot(self, name):
        assert self.args.output, 'screenshot requires --output'
        session = self.ctx.new_cdp_session(self.p)
        try:
            image = session.send('Page.captureScreenshot', {'format': 'png'})
        finally:
            session.detach()
        file = self.args.output / f'{self.device}-{name}.png'
        file.write_bytes(base64.b64decode(image['data']))
        print(self.device, name, flush=True)
        return file.name

    def go(self, path='', fresh=False):
        if fresh and self.p.url != 'about:blank':
            self.p.evaluate('localStorage.clear();sessionStorage.clear()')
        self.p.goto(self.root + path)
        expect(self.l('body')).to_be_visible()

    def save(self, name, selector='body', shot=True, **fields):
        assert not self.errors, self.errors
        overflow = self.p.evaluate('document.documentElement.scrollWidth - innerWidth')
        assert overflow <= 1, (name, overflow)
        item = dict(case=name, text=self.l(selector).inner_text(), **fields)
        print(self.device, name, flush=True)
        if shot and self.args.output:
            file = self.args.output / f'{self.device}-{name}.png'
            self.p.screenshot(path=file)
            item['screenshot'] = file.name
        self.records.append(item)

    def copied(self, selector, value):
        self.p.evaluate('window.copied = null')
        self.click(selector)
        assert self.p.evaluate('window.copied') == value

    def expire(self):
        self.p.evaluate("key => localStorage.setItem(key, Date.now()-86400000)", PROMO_KEY)
        expect(self.l('#pro-eb-plan-price')).to_have_text('¥299')
        expect(self.l('.top-strip')).not_to_contain_text('¥99', use_inner_text=True)

    def promo_aux_attrs(self):
        return self.p.evaluate("""() => Array.from(document.querySelectorAll('[aria-label],[title]'))
          .map(el => ({tag: el.tagName, id: el.id, cls: String(el.className || ''),
                       aria: el.getAttribute('aria-label'), title: el.getAttribute('title')}))
          .filter(item => /早鸟|倒计时|剩余时间/.test((item.aria || '') + ' ' + (item.title || '')))""")

    def assert_promo_active_attrs(self):
        assert self.l('[data-dock-top]').get_attribute('aria-label') == '早鸟限时倒计时'
        assert self.l('[data-dock-header]').get_attribute('aria-label') == '早鸟限时倒计时'
        assert self.l('[data-dock-header]').get_attribute('title') == '早鸟限时倒计时 · 查看当前会员价格'
        assert self.l('.promo-status-timer').get_attribute('aria-label') == '早鸟剩余时间'
        assert self.l('#pro-lock-bar .pro-lock-timer').get_attribute('aria-label') == '早鸟剩余时间'
        assert self.l('#promo-pop-clock-source').get_attribute('aria-label') == '早鸟限时剩余时间'
        assert self.l('#promo-fly-popup .promo-popup-close').get_attribute('aria-label') == '关闭提示'
        assert self.l('[data-promo-replay]').get_attribute('title') == '查看 24 小时早鸟买断说明'

    def assert_promo_expired_attrs(self):
        stale = self.promo_aux_attrs()
        assert stale == [], stale
        assert self.l('#promo-fly-popup .promo-popup-close').get_attribute('aria-label') == '关闭提示'

    def prices(self):
        self.go()
        expect(self.l('.top-strip')).to_contain_text('¥99')
        self.p.locator('#pricing').scroll_into_view_if_needed()
        expect(self.l('#promo-fly-popup')).to_be_visible()
        self.assert_promo_active_attrs()
        self.save('first-promo', '#promo-fly-popup')
        self.click('[data-promo-popup-buy]')
        expect(self.l(MODAL)).to_be_visible()
        expect(self.l('#pro-modal-context')).to_contain_text('¥99')
        expect(self.l('[data-dock-header]')).not_to_have_attribute('hidden', '')
        self.copied('#pro-copy-note-btn', '电商策库早鸟99')
        self.p.wait_for_timeout(850)
        self.save('first-plan', MODAL, clipboard=self.p.evaluate('copied'))
        self.click(YEAR)
        expect(self.l('#pro-modal-context')).to_contain_text('¥199')
        self.copied('#pro-copy-note-btn', '电商策库年度199')
        self.click(PLAN)
        if self.payment_api:
            self.create('pro-lifetime')
            self.go()
            self.click('.top-strip-cta')
        # Cross 24h with the modal still open. No reload or event dispatch.
        self.expire()
        self.assert_promo_expired_attrs()
        expect(self.l('.pro-note-box')).to_be_hidden()
        assert self.l('#pro-copy-note-btn').get_attribute('data-copy-text') is None
        assert '¥99' not in self.l(MODAL).inner_text()
        expect(self.l('#pro-modal-context')).to_contain_text('永久买断 ¥299')
        expect(self.l(MODAL)).to_contain_text('核价')
        expect(self.l('#toast-root')).to_be_empty()
        self.save('cross-24h', MODAL)
        self.click(YEAR)
        self.copied('#pro-copy-note-btn', '电商策库年度199')
        if self.payment_api:
            self.create('pro-annual')
            self.go()
            self.click('.top-strip-cta')
        self.click(PLAN)
        expect(self.l('#pro-copy-note-btn')).to_be_hidden()
        self.p.keyboard.press('Escape')
        self.p.reload()
        expect(self.l('.price-cta-clay')).to_contain_text('¥299')
        self.assert_promo_expired_attrs()
        assert '¥99' not in self.l('body').inner_text()
        assert '¥99' not in self.l('#faq').text_content()
        expect(self.l('#faq')).to_contain_text('永久买断 ¥299')
        self.l('.promo-price-grid').scroll_into_view_if_needed()
        self.save('expired-pricing', '#pricing')
        self.click('.price-cta-clay')
        if self.payment_api:
            expect(self.l('#pro-alipay-submit-btn')).to_contain_text('¥299')
            self.wrong_amount = True
            self.click('#pro-alipay-submit-btn')
            expect(self.l('#pro-pay-status')).to_contain_text('核对')
            self.save('amount-mismatch', MODAL)
            self.wrong_amount = False
            self.create('pro-lifetime-regular')
        else:
            expect(self.l('#pro-pay-section')).to_be_hidden()
            self.copied('.pro-qr-caption button', CONTACT)
            self.save('expired-manual', MODAL, clipboard=CONTACT)
        for path in ['roles/ops/', 'skills/job-hunter-ops/', 'unlock/']:
            self.go(path)
            assert '¥99' not in self.l('body').inner_text()
            self.l('main [data-open-pro-modal], .unlock-page [data-open-pro-modal]').last.click()
            expect(self.l('#pro-modal-context')).to_contain_text('¥299')
            self.save('expired-' + path.split('/')[-2], MODAL, False)
        if self.device == 'mobile':
            self.p.keyboard.press('Escape')
            self.click('#mobile-menu-btn')
            self.click('.nav-mobile-pro')
            expect(self.l('#pro-modal-context')).to_contain_text('¥299')
            self.save('mobile-menu', MODAL)
        self.go('', fresh=True)
        self.click('.top-strip-cta')
        # Race: the timer has not rendered a new price yet.
        action = '#pro-alipay-submit-btn' if self.payment_api else '#pro-copy-note-btn'
        count = len(self.requests)
        self.p.evaluate("""([key, button]) => {
          localStorage.setItem(key, Date.now()-86400001); document.querySelector(button).click()
        }""", [PROMO_KEY, action])
        expect(self.l('#pro-modal-context')).to_contain_text('¥299')
        assert not self.p.evaluate('window.copied') and len(self.requests) == count
        self.save('boundary-click-blocked', MODAL, False)

    def create(self, sku, selector='#pro-alipay-submit-btn', quantity=1):
        self.click(selector)
        self.p.wait_for_url(HOST + '/fixture/' + sku)
        body = self.requests[-1]['create']
        assert body['skuId'] == sku and body['quantity'] == quantity
        self.save('local-redirect-' + sku, 'body', False, payload=body)

    def hold_create(self, ignore_abort=False):
        self.p.evaluate("""(ignoreAbort) => {
          if (!window.__realFetch) window.__realFetch = window.fetch.bind(window);
          window.__heldCreates = [];
          window.fetch = (input, init) => {
            const url = typeof input === 'string' ? input : input.url;
            if (url.includes('/api/orders/create')) {
              const opts = init ? { ...init } : {};
              const signal = opts.signal;
              delete opts.signal;
              const real = window.__realFetch(input, opts);
              real.catch(() => {});
              let resolveHeld, rejectHeld;
              const gate = new Promise((res, rej) => { resolveHeld = res; rejectHeld = rej; });
              const entry = { released: false, aborted: false };
              entry.release = () => {
                entry.released = true;
                if (entry.aborted && !ignoreAbort) return Promise.resolve();
                return real.then((res) => { resolveHeld(res); return res; });
              };
              if (signal) {
                const onAbort = () => {
                  entry.aborted = true;
                  if (!ignoreAbort) rejectHeld(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
                };
                if (signal.aborted) onAbort();
                else signal.addEventListener('abort', onAbort, { once: true });
              }
              window.__heldCreates.push(entry);
              return gate;
            }
            return window.__realFetch(input, init);
          };
        }""", ignore_abort)

    def unhold_create(self):
        self.p.evaluate('() => { if (window.__realFetch) window.fetch = window.__realFetch; }')

    def create_count(self):
        return sum(1 for item in self.requests if 'create' in item)

    def last_store_order(self):
        return list(self.store_orders.values())[-1]

    def manual_requests(self):
        return [item for item in self.requests if 'store_manual' in item]

    def create_requests(self):
        return [item for item in self.requests if 'create' in item]

    def seed_store_annual(self, order_id, active=True, status='PAID',
                          fulfillment='UNFULFILLED', expires='2027-12-17T00:00:00.000Z', token=TOKEN):
        self.store_orders[order_id] = dict(
            orderId=order_id, skuId='store-pro', quantity=1, amount=29,
            status=status, fulfillmentStatus=fulfillment, queryToken=token,
            memberActive=active, memberPriced=False, expiresAt=expires,
            created=dict(orderId=order_id, queryToken=token, amount=29, status=status))

    def store_member_calls(self):
        return [item['store_member'] for item in self.requests if 'store_member' in item]

    def store_lookup_post(self, order_id, token):
        self.p.fill('#store-lookup-order-id', order_id)
        self.p.fill('#store-lookup-token', token)
        self.click('#store-lookup-submit')

    def sku_online(self, sku):
        return self.store_online and sku in self.store_online_skus

    def submit_manual_checkout(self, target_sku='chatgpt-plus'):
        if self.sku_online(target_sku):
            self.click('#co-manual-submit-btn')
        else:
            self.click('#co-go-pay-btn')

    def pay_query(self):
        return '?payApi=' + HOST + self.payment_api_prefix

    @staticmethod
    def store_member_active(order):
        if not order.get('memberActive'):
            return False
        expires = order.get('expiresAt')
        if expires:
            try:
                expiry = datetime.fromisoformat(expires.replace('Z', '+00:00'))
                if expiry <= datetime.now(timezone.utc):
                    return False
            except ValueError:
                pass
        return True

    @staticmethod
    def parse_store_member_proof(proof):
        if not isinstance(proof, str) or not proof or len(proof) > 256:
            return None
        dot, colon = proof.find('.'), proof.find(':')
        positions = [idx for idx in (dot, colon) if idx > 0]
        if not positions:
            return None
        idx = min(positions)
        order_id, token = proof[:idx], proof[idx + 1:]
        if not order_id or not token or len(token) > 128:
            return None
        return order_id, token

    def store_proof_order(self, proof):
        parsed = self.parse_store_member_proof(proof)
        if not parsed:
            return None
        order_id, token = parsed
        order = self.store_orders.get(order_id)
        if not order or order['skuId'] != 'store-pro' or order['queryToken'] != token:
            return None
        return order

    def wait_member_calls(self, minimum):
        deadline = time.time() + 4
        while len(self.store_member_calls()) < minimum and time.time() < deadline:
            self.p.wait_for_timeout(50)
        assert len(self.store_member_calls()) >= minimum, self.store_member_calls()

    def delivery(self):
        self.go('unlock/', fresh=True)
        if self.unlock_api:
            self.p.fill('#unlock-code-input', 'TEST-CLAIM')
            self.click('#unlock-submit-btn')
            expect(self.l('#downloads-list a')).to_be_visible()
            self.save('online-claim', '#unlocked-panel')
        else:
            expect(self.l('h1')).to_contain_text('预览')
            self.p.fill('#unlock-code-input', 'LOCAL-SAMPLE')
            self.click('#unlock-submit-btn')
            expect(self.l('#unlock-error')).to_contain_text(CONTACT)
            self.save('offline-claim', '.unlock-page')
            self.click('#unlock-fill-demo')
            self.click('#unlock-submit-btn')
            expect(self.l('#unlocked-panel')).to_contain_text('演示')
            assert not self.l('#downloads-list a').count()
            self.l('#unlocked-panel').scroll_into_view_if_needed()
            self.save('demo-preview', '#unlocked-panel')
        self.go()
        self.click('.top-strip-cta')
        self.click('#pro-tab-redeem')
        self.p.fill('#modal-redeem-input', 'TEST-CLAIM')
        self.click('#modal-redeem-submit')
        expect(self.l('#modal-redeem-feedback')).to_contain_text('验证通过' if self.unlock_api else CONTACT)
        self.save('modal-claim', MODAL)
        if not self.unlock_api:
            self.click('#modal-fill-demo')
            self.click('#modal-redeem-submit')
            expect(self.l('#modal-redeem-feedback')).to_contain_text('演示清单')

    def lookup(self, oid, mode='sandbox', status='PAID', http=200, sku='pro-lifetime', activation=None):
        code = activation or ('TEST-MEMBER' if sku == 'store-pro' else 'TEST-CLAIM')
        data = dict(ok=True, mode=mode, orderNo=oid, status=status, quantity=1, amount='99.00',
                    skuTitle='本地样例', bizType='store' if sku == 'store-pro' else 'membership',
                    skuId=sku, activationCode=code, paidAt='2026-01-01T10:00:00Z',
                    instructions='测试数据中的发卡说明', message='测试数据中的交易话术')
        if status == 'REFUNDED':
            data['refundedAmount'] = '85.00'
        if status not in ('PAID', 'PAID_WAIT_RESTOCK', 'REFUNDED'):
            data.pop('paidAt')
        if sku == 'store-pro':
            data.update(amount='29.00', activationCode=code)
        elif sku.endswith('apple-gift'):
            data.update(bizType='store', skuTitle='礼品卡历史样例')
        if http != 200:
            data = dict(ok=False, error='INTERNAL TEST')
        self.responses[oid] = (http, data)
        if sku == 'store-pro' and mode == 'production' and http == 200:
            existing = self.store_orders.get(oid)
            if status == 'PAID':
                self.store_orders[oid] = dict(
                    orderId=oid, skuId='store-pro', quantity=1, amount=29, status='PAID',
                    fulfillmentStatus='UNFULFILLED', queryToken=TOKEN, memberActive=True,
                    memberPriced=False, expiresAt='2027-12-17T00:00:00.000Z',
                    created=dict(orderId=oid, queryToken=TOKEN, amount=29, status='PAID'))
            elif status in ('REFUNDED', 'CLOSED') and existing:
                existing['status'] = status
                existing['memberActive'] = False
        self.p.fill('#manual-order-no', oid)
        self.p.fill('#manual-query-token', TOKEN)
        self.click('#manual-submit-btn')
        if http == 200:
            expect(self.l('#fact-order-no')).to_have_text(oid)

    def placement(self, name):
        self.p.wait_for_function("""() => {
          const y = document.querySelector('#pay-status-card').getBoundingClientRect().top;
          return y > 65 && y < 110;
        }""")
        self.p.wait_for_timeout(240)
        y = self.l(CARD).bounding_box()['y']
        assert 65 < y < 110, y
        self.save(name, CARD, top=y)

    def payments(self):
        self.go('pay/result/', fresh=True)
        if not self.payment_api:
            expect(self.l('body')).to_contain_text('当前无法在线查单')
            expect(self.l('#manual-query-token')).to_be_hidden()
            self.copied('#status-actions [data-copy-text]', CONTACT)
            self.p.fill('#manual-order-no', 'ORD-LOCAL')
            self.click('#manual-submit-btn')
            expect(self.l(CARD)).to_contain_text('人工订单')
            self.p.wait_for_timeout(700)
            self.save('manual-order', CARD)
            self.click('[href$="#my-store-orders"]')
            expect(self.l('#my-store-orders')).to_be_visible()
            self.go('pay/result/' + self.pay_query())
        self.click('#manual-submit-btn')
        expect(self.l('#manual-form-error')).to_contain_text('订单编号')
        self.p.fill('#manual-order-no', 'LOCAL-ONLY')
        self.click('#manual-submit-btn')
        expect(self.l('#manual-form-error')).to_contain_text('查询凭证')
        labels = {'PAID': '测试订单，未实际扣款', 'PAID_WAIT_RESTOCK': '测试订单待补发',
                  'PENDING': '测试订单待确认', 'REFUNDED': '测试退款记录',
                  'CLOSED': '测试订单已关闭', 'EXPIRED': '测试订单已过期'}
        for mode in ('demo', 'sandbox'):
            for status, label in labels.items():
                oid = f'EC-{mode}-{status}'
                self.lookup(oid, mode, status)
                expect(self.l('#status-title')).to_contain_text(label)
                expect(self.l('#fact-amount-label')).to_have_text('测试订单金额')
                expect(self.l('#fact-time-label')).to_have_text('记录时间')
                expect(self.l(f'.recent-order-row:has([data-select-order="{oid}"])')).to_contain_text('测试')
                assert not re.search('向支付宝|前往支付宝|实付金额|已完成退款|原支付时间|测试数据中的', self.l(CARD).inner_text())
                for el in ['#act-continue-pay-btn', '#act-store-activate-btn', '#act-unlock-btn', '#restock-box']:
                    expect(self.l(el)).to_be_hidden()
                if status == 'REFUNDED':
                    expect(self.l('#fact-extra-label')).to_have_text('模拟退款金额')
                    expect(self.l('#fact-extra')).to_have_text('¥85.00')
                if status == 'PAID':
                    self.placement(mode + '-submitted')
                    self.copied('#copy-code-btn', 'TEST-CLAIM')
                    expect(self.l('body')).to_contain_text('已复制测试回执')
                    self.save(mode + '-copy', CARD)
                if mode == 'sandbox':
                    self.p.wait_for_timeout(950)
                self.save(mode + '-' + status, CARD, mode == 'sandbox')
        self.click('[data-select-order="EC-sandbox-PAID"]')
        expect(self.l('#status-title')).to_contain_text(labels['PAID'])
        self.placement('from-history')
        for status in labels:
            self.lookup('EC-REAL-FIXTURE-' + status, 'production', status)
            if status == 'PENDING':
                expect(self.l('#act-continue-pay-btn')).to_be_visible()
                expect(self.l('#fact-amount-label')).to_have_text('应付金额')
            if status == 'PAID':
                self.copied('#copy-code-btn', 'TEST-CLAIM')
                if self.unlock_api:
                    expect(self.l('body')).to_contain_text('已复制专属激活卡密')
                else:
                    expect(self.l('body')).to_contain_text('已复制返回卡密凭证')
                    expect(self.l('#instructions-block')).to_contain_text(CONTACT)
                assert self.l('#act-unlock-btn').is_visible() == self.unlock_api
            if status == 'PAID_WAIT_RESTOCK':
                expect(self.l('#restock-box')).to_be_visible()
            if status in ('PAID', 'PENDING', 'PAID_WAIT_RESTOCK'):
                self.p.wait_for_timeout(900)
            self.save('formal-fixture-' + status, CARD, status in ('PAID','PENDING','PAID_WAIT_RESTOCK'))
        self.lookup('EC-GIFT-PENDING', 'production', 'PENDING', sku='us-apple-gift')
        expect(self.l('#act-continue-pay-btn')).to_be_hidden()
        expect(self.l('#fact-amount-label')).to_have_text('原订单记录金额')
        self.save('historic-gift', CARD, False)
        for http, msg in [(403, '查询凭证不匹配'), (404, '请勿重复支付'), (500, '暂时无法获取最新支付状态')]:
            self.lookup('EC-ERR-' + str(http), http=http)
            expect(self.l(CARD)).to_contain_text(msg)
            expect(self.l('#order-facts')).to_be_hidden()
            assert not re.search('TOKEN MISMATCH|INTERNAL TEST', self.l(CARD).inner_text())
            self.p.wait_for_timeout(950)
            self.save('error-' + str(http), CARD)
        if not self.payment_api:
            self.go('pay/result/?payApi=off')
            for status in labels:
                self.click(f'[data-select-order="EC-sandbox-{status}"]')
                expect(self.l('#fact-status')).to_contain_text('测试')
                expect(self.l('#fact-time-label')).to_have_text('记录时间')
                expect(self.l('#act-continue-pay-btn')).to_be_hidden()
                expect(self.l('#fact-order-no')).to_have_text('EC-sandbox-' + status)
                if status == 'REFUNDED':
                    self.p.wait_for_timeout(900)
                self.save('cached-' + status, CARD, status == 'REFUNDED')
        self.p.once('dialog', lambda d: d.accept())
        self.click('#clear-history-btn')
        expect(self.l('#recent-orders-empty')).to_be_visible()
        self.p.reload()
        assert not self.l('.recent-order-row').count()

    def gifts(self, state):
        count = len(self.requests)
        before = self.p.evaluate('key => localStorage.getItem(key)', STORE)
        for country in ('us', 'hk'):
            selector = f'[data-gift-inquiry={country}-apple-gift]'
            card = '.store-product:has(' + selector + ')'
            assert not re.search('[¥$]|下单|口令', self.l(card).inner_text())
            self.copied(selector, CONTACT)
            expect(self.l(CHECKOUT)).to_be_hidden()
            self.save(country + '-quote-' + state, card, state == 'regular', clipboard=CONTACT)
        assert before == self.p.evaluate('key => localStorage.getItem(key)', STORE)
        assert len(self.requests) == count

    def store(self):
        creates_before = self.create_count()
        self.go('store/', fresh=True)
        assert self.p.get_attribute('body', 'data-store-online-enabled') == (
            'true' if self.store_online else 'false'
        )
        self.p.evaluate("""() => {
          localStorage.setItem('ecom_space_store_pro','true');
          for (const key of ['ecom_space_store_orders_v1','ecom_space_store_orders'])
            localStorage.setItem(key,JSON.stringify([{orderId:'OLD-DEMO',code:'OLD'}]));
        }""")
        self.p.reload()
        expect(self.l('#store-active-bar')).to_be_hidden()
        expect(self.l('#store-orders-badge')).to_have_text('0')
        self.gifts('regular')
        for sku in ('chatgpt-plus', 'claude-pro', 'cursor-pro', 'cloud-api'):
            btn = self.l(f'[data-buy-product="{sku}"]')
            if self.sku_online(sku):
                expect(btn).to_contain_text('立即下单 · 支付宝付款')
            elif self.store_api:
                expect(btn).to_contain_text('立即下单 · 人工核对付款')
                assert '支付宝' not in btn.inner_text()
            else:
                expect(btn).to_contain_text('立即下单 · 核验付款')
        if self.store_online:
            for sku in ('chatgpt-plus', 'claude-pro', 'cursor-pro', 'cloud-api'):
                if self.sku_online(sku):
                    continue
                create_before_card = self.create_count()
                manual_before_card = len(self.manual_requests())
                self.click(f'[data-buy-product="{sku}"]')
                expect(self.l(CHECKOUT)).to_be_visible()
                expect(self.l('#co-alipay-box')).to_be_hidden()
                expect(self.l('#co-manual-submit-btn')).to_be_hidden()
                expect(self.l('#co-go-pay-btn')).to_contain_text('提交订单 · 人工核对付款')
                assert '支付宝' not in self.l('#co-go-pay-btn').inner_text()
                self.click('#co-go-pay-btn')
                expect(self.l('#checkout-step-2')).to_be_visible()
                expect(self.l('#checkout-step-2')).to_contain_text('待人工核对')
                assert self.create_count() == create_before_card
                assert len(self.manual_requests()) == manual_before_card + 1
                assert self.manual_requests()[-1]['store_manual']['skuId'] == sku
                self.p.keyboard.press('Escape')
                expect(self.l(CHECKOUT)).to_be_hidden()
            self.go('store/', fresh=True)
        self.click(GATE)
        self.p.fill('#store-code-input', 'TEST-MEMBER')
        self.click('#store-activate-form button[type=submit]')
        expect(self.l('#store-code-error')).to_contain_text('本机未找到')
        self.save('code-no-record', '#store-pro-modal')
        if not self.store_pro_online:
            self.click('#store-pro-alipay-btn')
            expect(self.l('#co-warranty-line')).to_contain_text('客服说明开通方式')
            expect(self.l('#co-total-val')).to_have_text('¥29')
            self.save('manual-pro', CHECKOUT)
            self.click('#co-go-pay-btn')
            expect(self.l('#checkout-step-2')).to_contain_text('客服说明')
            self.save('manual-pro-order', CHECKOUT)
            self.p.keyboard.press('Escape')
        else:
            self.create('store-pro', '#store-pro-alipay-btn')
            self.go('store/')
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥168')
        expect(self.l('#co-prod-price')).to_have_text('¥168')
        expect(self.l('#co-warranty-line')).to_contain_text('常规单不含')
        if self.buy_online:
            expect(self.l('#co-go-pay-btn')).to_contain_text('前往支付宝')
            expect(self.l('#co-manual-submit-btn')).to_be_visible()
        elif self.store_api:
            expect(self.l('#co-go-pay-btn')).to_contain_text('提交订单')
            expect(self.l('#co-manual-submit-btn')).to_be_hidden()
            expect(self.l('#co-alipay-box')).to_be_hidden()
        else:
            expect(self.l('#co-go-pay-btn')).to_contain_text('生成订单号')
        self.save('regular', CHECKOUT)
        self.click('input[value=bundle]')
        expect(self.l('#co-total-val')).to_have_text('¥29' if (self.store_online or self.store_api) else '¥167')
        expect(self.l('#co-prod-price')).to_contain_text('常规价 ¥168')
        expect(self.l('#co-bundle-title')).to_contain_text('常规价 ¥168')
        expect(self.l('#co-qty-row')).to_be_hidden()
        expect(self.l('#co-qty-val')).to_have_text('1')
        self.p.evaluate("document.querySelector('#co-qty-inc').click()")
        expect(self.l('#co-qty-val')).to_have_text('1')
        expect(self.l('#co-total-val')).to_have_text('¥29' if (self.store_online or self.store_api) else '¥167')
        self.save('bundle', CHECKOUT)
        if self.store_pro_online:
            self.create('store-pro', '#co-go-pay-btn')
            self.go('store/')
            self.click(BUY)
        if self.buy_online:
            self.create('chatgpt-plus', '#co-go-pay-btn')
            assert not self.requests[-1]['create']['isStorePro']
        elif self.store_api:
            if not self.store_pro_online:
                self.click('input[value=regular]')
            create_before_manual = self.create_count()
            self.click('#co-go-pay-btn')
            assert self.create_count() == create_before_manual
            order = self.last_store_order()
            assert order['skuId'] == 'chatgpt-plus' and order['quantity'] == 1
            expect(self.l('#checkout-step-2')).to_contain_text(order['orderId'])
            expect(self.l('#checkout-step-2')).to_contain_text(order['queryToken'])
            expect(self.l('#checkout-step-2')).to_contain_text('待人工核对')
            expect(self.l('#checkout-step-2')).to_contain_text('未核款不发货')
            expect(self.l('#pay-order-status')).to_contain_text('已提交')
            self.click('#co-copy-order-summary-btn')
            summary = self.p.evaluate('copied')
            assert '¥168' in summary and order['orderId'] in summary and order['queryToken'] in summary
            assert '商店-ORD-' not in summary
            self.save('manual-contact', CHECKOUT, clipboard=summary)
            self.click('#co-view-orders-btn')
            self.p.reload()
            expect(self.l('#orders-list')).to_contain_text(order['orderId'])
            expect(self.l('#orders-list')).to_contain_text(order['queryToken'])
            expect(self.l('#orders-list')).to_contain_text('已提交')
            expect(self.l('#store-active-bar')).to_be_hidden()
            self.save('api-orders-saved', '#my-store-orders')
        else:
            self.click('input[value=regular]')
            self.click('#co-go-pay-btn')
            self.click('#co-copy-order-summary-btn')
            summary = self.p.evaluate('copied')
            assert '¥168' in summary and '商店-ORD-' in summary
            self.save('manual-contact', CHECKOUT, clipboard=summary)
            self.click('#co-view-orders-btn')
            self.p.reload()
            expect(self.l('#orders-list')).to_contain_text('商店-ORD-')
            expect(self.l('#store-active-bar')).to_be_hidden()
        self.go('pay/result/' + self.pay_query())
        self.lookup('EC-SAMPLE-PRO', 'sandbox', sku='store-pro')
        expect(self.l('#act-store-activate-btn')).to_be_hidden()
        self.go('store/')
        self.click('[data-open-pro-activate=code]')
        self.p.fill('#store-code-input', 'TEST-MEMBER')
        self.click('#store-activate-form button[type=submit]')
        expect(self.l('#store-code-error')).to_contain_text('本机未找到')
        self.go('pay/result/')
        self.lookup('EC-FORMAL-PRO', 'production', sku='store-pro')
        self.click('#act-store-activate-btn')
        expect(self.l('#store-code-input')).to_have_value('TEST-MEMBER')
        self.click('#store-activate-form button[type=submit]')
        expect(self.l('#store-active-bar')).to_be_visible()
        self.go('store/?payApi=off')
        self.gifts('member')
        self.click('#store-manage-member-btn')
        expect(self.l('#store-pro-modal-title')).to_have_text('管理本机商店 Pro')
        expect(self.l('#store-pro-alipay-btn')).to_be_hidden()
        expect(self.l('#store-toast')).not_to_have_class(re.compile('is-show'))
        self.save('manage-member', '#store-pro-modal')
        self.click('#store-clear-member-btn')
        expect(self.l('#store-active-bar')).to_be_hidden()
        self.click(BUY)
        self.click('input[value=code]')
        self.p.fill('#co-inline-code-input', 'TEST-MEMBER')
        self.click('#co-inline-code-btn')
        expect(self.l('#co-total-val')).to_have_text('¥138')
        self.save('restored-member', CHECKOUT)
        self.p.keyboard.press('Escape')
        self.p.once('dialog', lambda d: d.dismiss())
        self.click('#orders-clear-btn')
        assert self.l('#orders-list .order-row').count() > 0
        self.p.once('dialog', lambda d: d.accept())
        self.click('#orders-clear-btn')
        expect(self.l('#store-toast')).to_contain_text('不影响')
        self.save('cleared-orders', '#store-toast')
        self.p.reload()
        expect(self.l('#store-orders-badge')).to_have_text('0')
        expect(self.l('#store-active-bar')).to_be_visible()
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥138')
        if self.buy_online:
            self.create('chatgpt-plus', '#co-go-pay-btn')
            assert self.requests[-1]['create']['isStorePro']
            self.go('store/')
        else:
            self.p.keyboard.press('Escape')
        self.click('#store-exit-btn')
        expect(self.l('#store-active-bar')).to_be_hidden()
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥168')
        self.click('input[value=code]')
        self.p.fill('#co-inline-code-input', 'TEST-MEMBER')
        self.click('#co-inline-code-btn')
        expect(self.l('#co-inline-code-err')).to_contain_text('本机未找到')
        self.save('cleared-no-restore', CHECKOUT)
        if not self.store_online:
            assert self.create_count() == creates_before, 'store must not call main payment create when store online is off'
        if self.store_api:
            self.store_api_checks()
        else:
            self.store_static_checks()
        self.store_shared_link_checks()
        self.store_result_guide_checks()

    def store_static_checks(self):
        sentinel = '本机备注-静态勿上传-7Q2Z'
        self.go('store/', fresh=True)
        assert self.p.get_attribute('body', 'data-store-online-enabled') == 'false'
        expect(self.l('#store-active-bar')).to_be_hidden()
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥168')
        note = self.l('#co-contact-note').inner_text()
        assert '仅保存在本机' in note and '不会随订单上传' in note and '请勿填写' in note, note
        placeholder = self.p.get_attribute('#co-contact-input', 'placeholder') or ''
        assert '请勿填写' in placeholder and '不会上传' in placeholder, placeholder
        self.p.fill('#co-contact-input', sentinel)
        self.click('#co-go-pay-btn')
        expect(self.l('#checkout-step-2')).to_be_visible()
        expect(self.l('#pay-order-item')).to_contain_text('ChatGPT Plus 官方月度代充')
        banner = self.l('#pay-manual-banner').inner_text()
        assert '仅保存在本机' in banner and '不会随订单上传' in banner, banner
        self.click('#co-copy-order-summary-btn')
        summary = self.p.evaluate('copied')
        assert sentinel in summary and '本机备注（仅本机保存，未上传）' in summary, summary
        saved = self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)
        assert saved[0]['contact'] == sentinel and saved[0]['productName'] == 'ChatGPT Plus 官方月度代充'
        self.save('static-local-remark', CHECKOUT, clipboard=summary)
        self.p.keyboard.press('Escape')
        self.p.reload()
        expect(self.l('#orders-list')).to_contain_text('本机备注（未上传）：' + sentinel)
        expect(self.l('#orders-list')).to_contain_text('ChatGPT Plus 官方月度代充')

        # 年卡组合：数量固定为 1；展示年卡名优先；备注仅本机
        self.click(BUY)
        self.click('input[value=bundle]')
        expect(self.l('#co-qty-row')).to_be_hidden()
        expect(self.l('#co-qty-val')).to_have_text('1')
        expect(self.l('#co-total-val')).to_have_text('¥167')
        self.p.evaluate("document.querySelector('#co-qty-inc').click()")
        expect(self.l('#co-qty-val')).to_have_text('1')
        expect(self.l('#co-total-val')).to_have_text('¥167')
        self.p.fill('#co-contact-input', sentinel)
        self.click('#co-go-pay-btn')
        expect(self.l('#checkout-step-2')).to_be_visible()
        item_text = self.l('#pay-order-item').inner_text()
        assert item_text.startswith('商店 Pro 年度会员（开通后本商品享会员价 ¥138/份）'), item_text
        banner = self.l('#pay-manual-banner').inner_text()
        assert '仅保存在本机' in banner and '不会随订单上传' in banner, banner
        self.click('#co-copy-order-summary-btn')
        summary = self.p.evaluate('copied')
        assert sentinel in summary and '本机备注（仅本机保存，未上传）' in summary, summary
        assert '商店 Pro 年度会员' in summary
        saved = self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)
        assert saved[0]['productName'].startswith('商店 Pro 年度会员'), saved[0]
        assert saved[0]['includedPro'] is True and saved[0]['amount'] == 167
        self.save('static-bundle-annual-first', CHECKOUT, clipboard=summary)
        self.p.keyboard.press('Escape')
        self.p.reload()
        expect(self.l('#orders-list')).to_contain_text('商店 Pro 年度会员')
        expect(self.l('#orders-list')).to_contain_text('本机备注（未上传）：' + sentinel)
        self.save('static-orders-list', '#my-store-orders')

        # 静态模式：结账期间本机会员状态失效，已显示的 138 报价变化后首击不得落单，刷新为 168 并要求二次确认
        self.go('store/', fresh=True)
        self.p.evaluate("""({memberKey}) => {
          localStorage.setItem(memberKey, JSON.stringify({
            verified: true, source: 'backend_verified', mode: 'production',
            orderNo: 'STATIC-MEMBER', code: 'STATIC-CODE', activatedAt: '2026-01-01T00:00:00Z'
          }));
        }""", {'memberKey': 'ecom_space_store_pro_v2'})
        self.p.reload()
        expect(self.l('#store-active-bar')).to_be_visible()
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥138')
        stored_before = len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE))
        self.p.evaluate("key => localStorage.removeItem(key)", 'ecom_space_store_pro_v2')
        self.click('#co-go-pay-btn')
        expect(self.l('#co-total-val')).to_have_text('¥168')
        expect(self.l('#co-prod-price')).to_have_text('¥168')
        expect(self.l('#co-total-label')).to_contain_text('报价已刷新，请重新核对确认')
        expect(self.l('#co-step1-error')).to_contain_text('页面报价已变化')
        expect(self.l('#co-step1-error')).to_contain_text('重新核对并确认')
        expect(self.l('#co-step1-error')).to_contain_text('未重新确认不会创建新订单')
        expect(self.l('#checkout-step-2')).to_be_hidden()
        expect(self.l('#store-active-bar')).to_be_hidden()
        assert len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)) == stored_before
        self.save('static-quote-expired-refresh', CHECKOUT)
        self.p.wait_for_timeout(250)
        assert len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)) == stored_before
        self.click('#co-go-pay-btn')
        expect(self.l('#checkout-step-2')).to_be_visible()
        saved = self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)
        assert len(saved) == stored_before + 1
        rec = saved[0]
        assert rec['amount'] == 168 and rec['productId'] == 'chatgpt-plus', rec
        assert rec.get('includedPro') is False and rec.get('isProOrder') is False, rec
        self.save('static-quote-expired-reconfirmed', CHECKOUT)

    def store_api_checks(self):
        # 1) Original local orders stay intact alongside server-backed records
        self.go('store/', fresh=True)
        self.p.evaluate("""() => {
          localStorage.setItem('ecom_space_store_orders_v2', JSON.stringify([{
            orderId:'ORD-LOCAL-KEEP', productId:'chatgpt-plus', productName:'ChatGPT Plus 官方月度代充',
            amount:168, noteCode:'商店-ORD-LOCAL-KEEP', source:'manual_pending', createdAt:1765900000000
          }]));
        }""")
        self.p.reload()
        expect(self.l('#orders-list')).to_contain_text('ORD-LOCAL-KEEP')
        expect(self.l('#orders-list')).to_contain_text('商店-ORD-LOCAL-KEEP')
        self.save('api-legacy-order-kept', '#my-store-orders')

        # 2) Manual endpoint failure: honest error, button restored, nothing saved
        self.store_manual_error = True
        manual_before = sum(1 for r in self.requests if 'store_manual' in r)
        self.click(BUY)
        self.submit_manual_checkout()
        expect(self.l('#co-step1-error')).to_contain_text('订单服务暂时繁忙')
        if self.buy_online:
            expect(self.l('#co-manual-submit-btn')).to_be_enabled()
            expect(self.l('#co-manual-submit-btn')).to_contain_text('人工核对')
        else:
            expect(self.l('#co-go-pay-btn')).to_be_enabled()
            expect(self.l('#co-go-pay-btn')).to_contain_text('提交订单')
        assert len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)) == 1
        assert sum(1 for r in self.requests if 'store_manual' in r) == manual_before + 1
        self.save('api-submit-error', CHECKOUT)
        self.store_manual_error = False

        # 3) Successful manual submit saves order + query credential + submitted status
        self.submit_manual_checkout()
        order = self.last_store_order()
        assert order['skuId'] == 'chatgpt-plus' and order['quantity'] == 1 and order['amount'] == 168
        expect(self.l('#checkout-step-2')).to_contain_text(order['orderId'])
        expect(self.l('#checkout-step-2')).to_contain_text(order['queryToken'])
        expect(self.l('#pay-order-status')).to_contain_text('已提交 · 待人工核对')
        expect(self.l('#pay-order-status')).to_contain_text('未核款不发货')
        expect(self.l('#pay-manual-banner')).to_contain_text('未核款不发货')
        expect(self.l('#pay-manual-banner')).to_contain_text(CONTACT)
        assert '待人工核对' in self.l('#pay-manual-banner').inner_text()
        self.click('#co-copy-order-summary-btn')
        summary = self.p.evaluate('copied')
        assert order['orderId'] in summary and order['queryToken'] in summary and '¥168' in summary
        self.save('api-submit-step2', CHECKOUT, clipboard=summary)
        saved = self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)
        rec = next(o for o in saved if o['orderId'] == order['orderId'])
        assert rec['source'] == 'store_api' and rec['queryToken'] == order['queryToken']
        assert rec['status'] == 'PENDING' and rec['amount'] == 168
        self.p.keyboard.press('Escape')

        # 4) Reload keeps old local order and new server-backed order
        self.p.reload()
        expect(self.l('#orders-list')).to_contain_text(order['orderId'])
        expect(self.l('#orders-list')).to_contain_text(order['queryToken'])
        expect(self.l('#orders-list')).to_contain_text('ORD-LOCAL-KEEP')
        expect(self.l('#orders-list')).to_contain_text('已提交')
        self.save('api-orders-reload', '#my-store-orders')

        # 5) Cross-device lookup on a clean browser
        self.p.evaluate('localStorage.clear()')
        self.p.reload()
        expect(self.l('#orders-list')).to_be_hidden()
        self.click('#store-lookup-fill-saved')
        expect(self.l('#store-lookup-error')).to_contain_text('暂未保存')
        self.store_lookup_post(order['orderId'], 'WRONG-TOKEN')
        expect(self.l('#store-lookup-error')).to_contain_text('查询令牌不正确')
        assert not self.l('#store-lookup-result').is_visible()
        self.save('api-lookup-error', '#store-lookup')
        self.store_lookup_error = True
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('#store-lookup-error')).to_contain_text('查询服务暂时不可用')
        assert not self.l('#store-lookup-result').is_visible()
        self.store_lookup_error = False
        lookups_before = sum(1 for r in self.requests if 'store_lookup' in r)
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('#store-lookup-result')).to_be_visible()
        expect(self.l('#store-lookup-result')).to_contain_text('已提交 · 待人工核对')
        expect(self.l('#store-lookup-result')).to_contain_text('未核款不发货')
        expect(self.l('#store-lookup-result')).to_contain_text(order['orderId'])
        expect(self.l('.store-lookup-member')).to_have_count(0)
        lookups = [r['store_lookup'] for r in self.requests if 'store_lookup' in r]
        assert len(lookups) == lookups_before + 1
        assert lookups[-1] == {'orderId': order['orderId'], 'queryToken': order['queryToken']}
        self.save('api-lookup-submitted', '#store-lookup')
        assert len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)) == 1
        self.p.fill('#store-lookup-order-id', '')
        self.p.fill('#store-lookup-token', '')
        self.click('#store-lookup-fill-saved')
        assert self.l('#store-lookup-order-id').input_value() == order['orderId']
        assert self.l('#store-lookup-token').input_value() == order['queryToken']

        # 6) Real backend status/fulfillment progression: paid != completed; wait restock / processing != completed
        order['status'] = 'PAID'
        order['fulfillmentStatus'] = 'UNFULFILLED'
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('.store-lookup-card')).to_contain_text('已收款')
        expect(self.l('.store-lookup-card')).to_contain_text('待履约 · 尚未完成')
        expect(self.l('.store-lookup-card')).not_to_contain_text('实际完成')
        self.save('api-lookup-paid', '.store-lookup-card')
        order['fulfillmentStatus'] = 'PENDING_FULFILLMENT'
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('.store-lookup-card')).to_contain_text('待履约 · 尚未完成')
        order['fulfillmentStatus'] = 'WAIT_RESTOCK'
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('.store-lookup-card')).to_contain_text('已收款 · 待补发（尚未完成）')
        expect(self.l('.store-lookup-card')).to_contain_text('待补发 · 尚未完成（未交付）')
        expect(self.l('.store-lookup-card')).not_to_contain_text('实际完成')
        self.save('api-lookup-restock', '.store-lookup-card')
        order['fulfillmentStatus'] = 'IN_PROGRESS'
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('.store-lookup-card')).to_contain_text('履约中 · 尚未完成')
        self.save('api-lookup-processing', '.store-lookup-card')
        order['fulfillmentStatus'] = 'COMPLETED'
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('.store-lookup-card')).to_contain_text('已收款 · 实际完成')
        self.save('api-lookup-completed', '.store-lookup-card')
        order['fulfillmentStatus'] = 'AFTER_SALE'
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('.store-lookup-card')).to_contain_text('已收款 · 售后登记中（未撤权，以实际权益与退款为准）')
        expect(self.l('.store-lookup-card')).to_contain_text('售后登记中（不代表撤权，以实际权益与退款为准）')
        expect(self.l('.store-lookup-card')).to_contain_text('已收款（订单售后登记中）')
        expect(self.l('.store-lookup-card')).not_to_contain_text('已撤权')
        expect(self.l('.store-lookup-card')).not_to_contain_text('实际完成')
        self.save('api-lookup-after-sale', '.store-lookup-card')
        order['fulfillmentStatus'] = 'REVOKED'
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('.store-lookup-card')).to_contain_text('已收款 · 已撤权（不交付）')
        expect(self.l('.store-lookup-card')).not_to_contain_text('实际完成')
        self.save('api-lookup-revoked', '.store-lookup-card')
        order['status'] = 'CLOSED'
        order['fulfillmentStatus'] = 'UNFULFILLED'
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('.store-lookup-card')).to_contain_text('已关闭 · 不交付')
        self.save('api-lookup-closed', '.store-lookup-card')

        # 7) Annual card: pending does not unlock; paid + active restores membership
        self.go('store/', fresh=True)
        self.click(GATE)
        if self.store_pro_online:
            expect(self.l('#store-pro-manual-btn')).to_be_visible()
            self.click('#store-pro-manual-btn')
            expect(self.l('#co-manual-submit-btn')).to_be_visible()
            self.click('#co-manual-submit-btn')
        else:
            self.click('#store-pro-alipay-btn')
            expect(self.l('#co-manual-submit-btn')).to_be_hidden()
            self.click('#co-go-pay-btn')
        annual = self.last_store_order()
        assert annual['skuId'] == 'store-pro' and annual['quantity'] == 1 and annual['amount'] == 29
        expect(self.l('#checkout-step-2')).to_contain_text(annual['orderId'])
        expect(self.l('#checkout-step-2')).to_contain_text(annual['queryToken'])
        self.save('api-annual-step2', CHECKOUT)
        self.p.keyboard.press('Escape')
        annual_proof = f"{annual['orderId']}.{annual['queryToken']}"

        self.p.evaluate('localStorage.clear()')
        self.p.reload()
        member_before = len(self.store_member_calls())
        self.store_lookup_post(annual['orderId'], annual['queryToken'])
        expect(self.l('.store-lookup-member')).to_contain_text('尚未生效')
        expect(self.l('.store-lookup-member')).to_contain_text('未核款不发货')
        expect(self.l('#store-lookup-result')).to_contain_text('待人工核对')
        expect(self.l('#store-active-bar')).to_be_hidden()
        assert not self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')")
        calls = self.store_member_calls()
        assert len(calls) == member_before + 1
        assert calls[-1] == {'orderId': annual['orderId'], 'queryToken': annual['queryToken']}
        self.save('api-member-pending', '#store-lookup')

        annual['status'] = 'PAID'
        annual['fulfillmentStatus'] = 'UNFULFILLED'
        annual['memberActive'] = True
        annual['expiresAt'] = '2027-12-17T00:00:00.000Z'
        self.store_lookup_post(annual['orderId'], annual['queryToken'])
        expect(self.l('.store-lookup-member')).to_contain_text('已恢复')
        expect(self.l('.store-lookup-member')).to_contain_text('2027')
        expect(self.l('#store-active-bar')).to_be_visible()
        state = json.loads(self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')"))
        assert state['source'] == 'store_api_member' and state['orderNo'] == annual['orderId']
        assert state['expiresAt'] == annual['expiresAt'] and state['memberProof'] == annual_proof
        assert state['queryToken'] == annual['queryToken']
        self.save('api-member-restored', '#store-lookup')
        self.click('#store-manage-member-btn')
        expect(self.l('#store-pro-manage-meta')).to_contain_text('年卡到期时间')
        expect(self.l('#store-pro-modal')).to_contain_text(annual['orderId'])
        self.save('api-member-manage', '#store-pro-modal')
        self.p.keyboard.press('Escape')
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥138')
        self.save('api-member-price', CHECKOUT)
        self.p.keyboard.press('Escape')

        # 8) Background revalidate on reload: active stays, inactive revokes
        member_before = len(self.store_member_calls())
        self.p.reload()
        self.wait_member_calls(member_before + 1)
        expect(self.l('#store-active-bar')).to_be_visible()
        assert self.store_member_calls()[-1] == {'orderId': annual['orderId'], 'queryToken': annual['queryToken']}
        annual['memberActive'] = False
        member_before = len(self.store_member_calls())
        self.p.reload()
        self.wait_member_calls(member_before + 1)
        expect(self.l('#store-active-bar')).to_be_hidden()
        assert self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')") is None

        # 9) Full refund revokes matching annual membership without claiming completed
        annual['status'] = 'PAID'
        annual['fulfillmentStatus'] = 'COMPLETED'
        annual['memberActive'] = True
        self.store_lookup_post(annual['orderId'], annual['queryToken'])
        expect(self.l('#store-active-bar')).to_be_visible()
        annual['status'] = 'REFUNDED'
        annual['fulfillmentStatus'] = 'COMPLETED'
        annual['memberActive'] = False
        member_before = len(self.store_member_calls())
        self.store_lookup_post(annual['orderId'], annual['queryToken'])
        expect(self.l('.store-lookup-member')).to_contain_text('已撤销')
        expect(self.l('#store-lookup-result')).to_contain_text('已退款')
        expect(self.l('#store-lookup-result')).not_to_contain_text('实际完成')
        expect(self.l('#store-active-bar')).to_be_hidden()
        assert self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')") is None
        assert len(self.store_member_calls()) == member_before
        self.save('api-revoked-refund', '#store-lookup')

        # 10) Partial refund keeps membership; revoking another order must not clear the annual membership
        annual['status'] = 'PAID'
        annual['fulfillmentStatus'] = 'UNFULFILLED'
        annual['memberActive'] = True
        self.store_lookup_post(annual['orderId'], annual['queryToken'])
        expect(self.l('#store-active-bar')).to_be_visible()
        order['status'] = 'CLOSED'
        order['fulfillmentStatus'] = 'UNFULFILLED'
        self.store_lookup_post(order['orderId'], order['queryToken'])
        expect(self.l('#store-lookup-result')).to_contain_text('已关闭')
        expect(self.l('#store-active-bar')).to_be_visible()
        state = json.loads(self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')"))
        assert state['orderNo'] == annual['orderId']
        self.save('api-revoked-other-kept', '#store-lookup')

        # 11) Member-priced purchase sends memberProof; saved local proof verifies membership via memberProof
        self.go('store/')
        expect(self.l('#store-active-bar')).to_be_visible()
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥138')
        manual_before = sum(1 for r in self.requests if 'store_manual' in r)
        self.submit_manual_checkout()
        manual_calls = [r['store_manual'] for r in self.requests if 'store_manual' in r]
        assert len(manual_calls) == manual_before + 1
        assert manual_calls[-1]['skuId'] == 'chatgpt-plus' and manual_calls[-1]['quantity'] == 1
        assert manual_calls[-1].get('memberProof') == annual_proof, manual_calls[-1]
        member_order = self.last_store_order()
        assert member_order['amount'] == 138 and member_order['memberPriced'] is True
        expect(self.l('#checkout-step-2')).to_contain_text('¥138')
        self.save('api-member-priced-order', CHECKOUT)
        self.p.keyboard.press('Escape')
        self.p.reload()
        saved = self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)
        member_rec = next(o for o in saved if o['orderId'] == member_order['orderId'])
        assert member_rec['memberProof'] == annual_proof
        # same-device saved proof calls /api/store/member with {memberProof}
        self.p.evaluate("localStorage.removeItem('ecom_space_store_pro_v2')")
        self.p.reload()
        expect(self.l('#store-active-bar')).to_be_hidden()
        member_order['status'] = 'PAID'
        member_order['fulfillmentStatus'] = 'COMPLETED'
        member_before = len(self.store_member_calls())
        self.store_lookup_post(member_order['orderId'], member_order['queryToken'])
        expect(self.l('.store-lookup-member')).to_contain_text('已恢复')
        expect(self.l('#store-lookup-result')).to_contain_text('实际完成')
        expect(self.l('#store-active-bar')).to_be_visible()
        calls = self.store_member_calls()
        assert len(calls) == member_before + 1 and calls[-1] == {'memberProof': annual_proof}, calls
        state = json.loads(self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')"))
        assert state['orderNo'] == annual['orderId'] and state['memberProof'] == annual_proof
        assert state['queryToken'] == annual['queryToken']
        self.save('api-member-proof', '#store-lookup')

        # cross-device lookup of a member-priced product order without local proof stays neutral
        self.p.evaluate('localStorage.clear()')
        self.p.reload()
        member_before = len(self.store_member_calls())
        self.store_lookup_post(member_order['orderId'], member_order['queryToken'])
        expect(self.l('#store-lookup-result')).to_contain_text('实际完成')
        expect(self.l('.store-lookup-member')).to_have_count(0)
        expect(self.l('#store-active-bar')).to_be_hidden()
        assert len(self.store_member_calls()) == member_before
        self.save('api-member-proof-cross-device', '#store-lookup')

        # 12) Member endpoint error keeps cached benefits; expired card revokes
        self.store_lookup_post(annual['orderId'], annual['queryToken'])
        expect(self.l('#store-active-bar')).to_be_visible()
        self.store_member_error = True
        self.store_lookup_post(annual['orderId'], annual['queryToken'])
        expect(self.l('.store-lookup-member')).to_contain_text('暂时无法核对')
        expect(self.l('#store-active-bar')).to_be_visible()
        assert json.loads(self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')"))['orderNo'] == annual['orderId']
        self.save('api-member-verify-error', '#store-lookup')
        self.store_member_error = False
        annual['expiresAt'] = '2020-01-01T00:00:00.000Z'
        self.store_lookup_post(annual['orderId'], annual['queryToken'])
        expect(self.l('.store-lookup-member')).to_contain_text('未生效')
        expect(self.l('#store-active-bar')).to_be_hidden()
        assert self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')") is None
        self.save('api-member-expired', '#store-lookup')

        # 13) Invalid memberProof (403 INVALID_MEMBER_PROOF) revokes cached membership honestly
        annual['expiresAt'] = '2027-12-17T00:00:00.000Z'
        annual['memberActive'] = True
        self.store_lookup_post(annual['orderId'], annual['queryToken'])
        expect(self.l('#store-active-bar')).to_be_visible()
        bad_proof = f"{annual['orderId']}.WRONGTOKEN"
        self.p.evaluate("""({oid, proof, key}) => {
          const list = JSON.parse(localStorage.getItem(key) || '[]');
          const rec = list.find(o => o.orderId === oid);
          if (rec) rec.memberProof = proof;
          localStorage.setItem(key, JSON.stringify(list));
        }""", {'oid': member_order['orderId'], 'proof': bad_proof, 'key': STORE})
        self.store_lookup_post(member_order['orderId'], member_order['queryToken'])
        expect(self.l('.store-lookup-member')).to_contain_text('会员凭证无效')
        expect(self.l('#store-active-bar')).to_be_hidden()
        assert self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')") is None
        assert self.store_member_calls()[-1] == {'memberProof': bad_proof}
        self.save('api-member-invalid-proof', '#store-lookup')

        self.store_guard_checks()

    def store_guard_checks(self):
        sentinel = '本机备注-人工勿上传-8K3M'
        # 1) 年卡 / 年卡组合：人工下单数量为 1、先展示年卡名、备注仅本机不上传
        self.go('store/', fresh=True)
        assert self.p.get_attribute('body', 'data-store-online-enabled') == (
            'true' if self.store_online else 'false'
        )
        expect(self.l('#store-active-bar')).to_be_hidden()
        self.click(BUY)
        self.click('input[value=bundle]')
        expect(self.l('#co-qty-row')).to_be_hidden()
        expect(self.l('#co-qty-val')).to_have_text('1')
        expect(self.l('#co-total-val')).to_have_text('¥29')
        self.p.evaluate("document.querySelector('#co-qty-inc').click()")
        expect(self.l('#co-qty-val')).to_have_text('1')
        expect(self.l('#co-total-val')).to_have_text('¥29')
        note = self.l('#co-contact-note').inner_text()
        assert '仅保存在本机' in note and '不会随订单上传' in note and '请勿填写' in note, note
        placeholder = self.p.get_attribute('#co-contact-input', 'placeholder') or ''
        assert '请勿填写' in placeholder and '不会上传' in placeholder, placeholder
        self.p.fill('#co-contact-input', sentinel)
        manual_before = len(self.manual_requests())
        self.submit_manual_checkout('store-pro')
        expect(self.l('#checkout-step-2')).to_be_visible()
        calls = self.manual_requests()
        assert len(calls) == manual_before + 1
        req, req_path = calls[-1]['store_manual'], calls[-1]['path']
        assert req_path == self.store_api_prefix + '/api/store/manual', req_path
        assert req['skuId'] == 'store-pro' and req['quantity'] == 1, req
        assert type(req['expectedAmount']) in (int, float) and req['expectedAmount'] == 29, req
        assert set(req.keys()) == {'skuId', 'quantity', 'requestId', 'expectedAmount'}, req
        assert sentinel not in json.dumps(req, ensure_ascii=False)
        order = self.last_store_order()
        assert order['skuId'] == 'store-pro' and order['quantity'] == 1 and order['amount'] == 29
        assert order['expectedAmount'] == 29 and order['memberPriced'] is False
        expect(self.l('#checkout-step-2')).to_contain_text(order['orderId'])
        item_text = self.l('#pay-order-item').inner_text()
        assert item_text.startswith('商店 Pro 年度会员（开通后本商品享会员价 ¥138/份）'), item_text
        banner = self.l('#pay-manual-banner').inner_text()
        assert '仅保存在本机' in banner and '不会随订单上传' in banner, banner
        self.click('#co-copy-order-summary-btn')
        summary = self.p.evaluate('copied')
        assert sentinel in summary and '本机备注（仅本机保存，未上传）' in summary, summary
        saved = self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)
        rec = next(o for o in saved if o['orderId'] == order['orderId'])
        assert rec['productName'].startswith('商店 Pro 年度会员'), rec
        assert rec['productId'] == 'store-pro' and rec['contact'] == sentinel, rec
        self.save('guard-bundle-remark', CHECKOUT, clipboard=summary)
        self.p.keyboard.press('Escape')
        self.p.reload()
        expect(self.l('#orders-list')).to_contain_text('商店 Pro 年度会员')
        expect(self.l('#orders-list')).to_contain_text('本机备注（未上传）：' + sentinel)

        # 2) 旧版 backend_verified 缺 memberProof：先从订单服务恢复真实权益，再按会员价下单
        restore_oid = 'EC-OLD-BACKEND-ACTIVE'
        self.seed_store_annual(restore_oid, active=True)
        self.go('store/', fresh=True)
        self.p.evaluate("""({payKey, memberKey, oid, token, code}) => {
          localStorage.setItem(payKey, JSON.stringify([{
            orderNo: oid, queryToken: token, skuId: 'store-pro', skuTitle: '商店 Pro 年度会员',
            bizType: 'store', quantity: 1, amount: '29.00', status: 'PAID', mode: 'production',
            isStorePro: true, activationCode: code, createdAt: '2026-01-01T00:00:00.000Z'
          }]));
          localStorage.setItem(memberKey, JSON.stringify({
            verified: true, source: 'backend_verified', mode: 'production',
            orderNo: oid, code, activatedAt: '2026-01-01T00:00:00.000Z'
          }));
        }""", {'payKey': PAY_ORDERS_KEY, 'memberKey': 'ecom_space_store_pro_v2',
                 'oid': restore_oid, 'token': TOKEN, 'code': 'OLD-PROOF-CODE'})
        member_before = len(self.store_member_calls())
        self.p.reload()
        self.wait_member_calls(member_before + 1)
        expect(self.l('#store-active-bar')).to_be_visible()
        calls = self.store_member_calls()
        assert calls[-1] == {'orderId': restore_oid, 'queryToken': TOKEN}, calls[-1]
        member_req = [r for r in self.requests if 'store_member' in r][-1]
        assert member_req['path'] == self.store_api_prefix + '/api/store/member', member_req['path']
        state = json.loads(self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')"))
        assert state['source'] == 'store_api_member' and state['orderNo'] == restore_oid
        assert state['memberProof'] == f'{restore_oid}.{TOKEN}' and state['queryToken'] == TOKEN
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥138')
        manual_before = len(self.manual_requests())
        self.submit_manual_checkout()
        expect(self.l('#checkout-step-2')).to_be_visible()
        calls = self.manual_requests()
        assert len(calls) == manual_before + 1
        req = calls[-1]['store_manual']
        assert req['skuId'] == 'chatgpt-plus' and req['quantity'] == 1, req
        assert type(req['expectedAmount']) in (int, float) and req['expectedAmount'] == 138, req
        assert req.get('memberProof') == f'{restore_oid}.{TOKEN}', req
        assert 'contact' not in req
        order = self.last_store_order()
        assert order['amount'] == 138 and order['memberPriced'] is True and order['expectedAmount'] == 138
        expect(self.l('#checkout-step-2')).to_contain_text('¥138')
        self.save('guard-old-proof-restored', CHECKOUT)
        self.p.keyboard.press('Escape')

        # 3) 旧版 backend_verified 缺查询凭证 / 服务端已失效：不得显示 138，按常规价 168 展示并下单
        nocred_oid = 'EC-OLD-BACKEND-NOCRED'
        self.go('store/', fresh=True)
        self.p.evaluate("""({memberKey, oid}) => {
          localStorage.setItem(memberKey, JSON.stringify({
            verified: true, source: 'backend_verified', mode: 'production',
            orderNo: oid, code: 'OLD-NOCRED-CODE', activatedAt: '2026-01-01T00:00:00.000Z'
          }));
        }""", {'memberKey': 'ecom_space_store_pro_v2', 'oid': nocred_oid})
        member_before = len(self.store_member_calls())
        self.p.reload()
        self.p.wait_for_function("key => localStorage.getItem(key) === null", arg='ecom_space_store_pro_v2')
        expect(self.l('#store-toast')).to_contain_text('旧版会员记录缺少服务端凭证')
        expect(self.l('#store-active-bar')).to_be_hidden()
        assert self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')") is None
        assert len(self.store_member_calls()) == member_before
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥168')
        expect(self.l('#co-prod-price')).to_have_text('¥168')
        manual_before = len(self.manual_requests())
        self.submit_manual_checkout()
        expect(self.l('#checkout-step-2')).to_be_visible()
        calls = self.manual_requests()
        assert len(calls) == manual_before + 1
        req = calls[-1]['store_manual']
        assert type(req['expectedAmount']) in (int, float) and req['expectedAmount'] == 168, req
        assert 'memberProof' not in req and 'contact' not in req, req
        order = self.last_store_order()
        assert order['amount'] == 168 and order['memberPriced'] is False and order['expectedAmount'] == 168
        expect(self.l('#checkout-step-2')).to_contain_text('¥168')
        saved = self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)
        rec = next(o for o in saved if o['orderId'] == order['orderId'])
        assert rec['amount'] == 168 and not rec.get('memberProof'), rec
        self.save('guard-old-no-proof-regular', CHECKOUT)
        self.p.keyboard.press('Escape')

        inactive_oid = 'EC-OLD-BACKEND-INACTIVE'
        self.seed_store_annual(inactive_oid, active=False)
        self.go('store/', fresh=True)
        self.p.evaluate("""({payKey, memberKey, oid, token, code}) => {
          localStorage.setItem(payKey, JSON.stringify([{
            orderNo: oid, queryToken: token, skuId: 'store-pro', skuTitle: '商店 Pro 年度会员',
            bizType: 'store', quantity: 1, amount: '29.00', status: 'PAID', mode: 'production',
            isStorePro: true, activationCode: code, createdAt: '2026-01-01T00:00:00.000Z'
          }]));
          localStorage.setItem(memberKey, JSON.stringify({
            verified: true, source: 'backend_verified', mode: 'production',
            orderNo: oid, code, activatedAt: '2026-01-01T00:00:00.000Z'
          }));
        }""", {'payKey': PAY_ORDERS_KEY, 'memberKey': 'ecom_space_store_pro_v2',
                 'oid': inactive_oid, 'token': TOKEN, 'code': 'OLD-INACTIVE-CODE'})
        member_before = len(self.store_member_calls())
        self.p.reload()
        self.wait_member_calls(member_before + 1)
        self.p.wait_for_function("key => localStorage.getItem(key) === null", arg='ecom_space_store_pro_v2')
        expect(self.l('#store-active-bar')).to_be_hidden()
        assert self.store_member_calls()[-1] == {'orderId': inactive_oid, 'queryToken': TOKEN}
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥168')
        self.p.keyboard.press('Escape')

        # 4) 结账期间年卡失效：提交 403 后立即刷新页面内报价、标注重新确认，不自动发新单
        guard_oid = 'EC-GUARD-403'
        self.seed_store_annual(guard_oid, active=True)
        self.go('store/', fresh=True)
        self.store_lookup_post(guard_oid, TOKEN)
        expect(self.l('#store-active-bar')).to_be_visible()
        expect(self.l('.store-lookup-member')).to_contain_text('已恢复')
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥138')
        self.p.fill('#co-contact-input', sentinel)
        self.store_orders[guard_oid]['memberActive'] = False
        stored_before = len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE))
        manual_before = len(self.manual_requests())
        create_before = len(self.create_requests())
        self.submit_manual_checkout()
        expect(self.l('#co-step1-error')).to_contain_text('会员价已失效')
        expect(self.l('#co-step1-error')).to_contain_text('重新核对并确认')
        expect(self.l('#co-step1-error')).to_contain_text('未重新确认不会创建新订单')
        expect(self.l('#co-total-val')).to_have_text('¥168')
        expect(self.l('#co-prod-price')).to_have_text('¥168')
        expect(self.l('#co-total-label')).to_contain_text('报价已刷新，请重新核对确认')
        expect(self.l('#store-active-bar')).to_be_hidden()
        expect(self.l('#checkout-step-2')).to_be_hidden()
        assert self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')") is None
        assert len(self.manual_requests()) == manual_before + 1
        assert len(self.create_requests()) == create_before
        assert len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)) == stored_before
        self.save('guard-403-manual-refresh', CHECKOUT)
        self.p.wait_for_timeout(350)
        assert len(self.manual_requests()) == manual_before + 1, 'must not auto-create a new order'
        assert len(self.create_requests()) == create_before
        assert len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)) == stored_before
        # 用户重新核对并显式点击后才发送常规价 168 订单
        self.submit_manual_checkout()
        expect(self.l('#checkout-step-2')).to_be_visible()
        calls = self.manual_requests()
        assert len(calls) == manual_before + 2
        req = calls[-1]['store_manual']
        assert type(req['expectedAmount']) in (int, float) and req['expectedAmount'] == 168, req
        assert 'memberProof' not in req and 'contact' not in req, req
        assert req['requestId'] != calls[-2]['store_manual']['requestId']
        order = self.last_store_order()
        assert order['amount'] == 168 and order['memberPriced'] is False
        expect(self.l('#checkout-step-2')).to_contain_text('¥168')
        expect(self.l('#checkout-step-2')).to_contain_text(order['orderId'])
        self.save('guard-403-manual-reconfirmed', CHECKOUT)
        self.p.keyboard.press('Escape')

        if self.buy_online:
            # 在线创建订单遇到 403 同样立即刷新报价并要求重新确认，不跳转、不保存失败单
            self.store_orders[guard_oid]['memberActive'] = True
            self.store_lookup_post(guard_oid, TOKEN)
            expect(self.l('#store-active-bar')).to_be_visible()
            self.click(BUY)
            expect(self.l('#co-total-val')).to_have_text('¥138')
            self.store_orders[guard_oid]['memberActive'] = False
            create_before = len(self.create_requests())
            pay_before = len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', PAY_ORDERS_KEY))
            self.click('#co-go-pay-btn')
            expect(self.l('#co-step1-error')).to_contain_text('会员价已失效')
            expect(self.l('#co-step1-error')).to_contain_text('重新核对并确认')
            expect(self.l('#co-step1-error')).to_contain_text('未重新确认不会创建新订单')
            expect(self.l('#co-total-val')).to_have_text('¥168')
            expect(self.l('#co-prod-price')).to_have_text('¥168')
            expect(self.l('#co-total-label')).to_contain_text('报价已刷新，请重新核对确认')
            expect(self.l('#store-active-bar')).to_be_hidden()
            expect(self.l('#checkout-step-2')).to_be_hidden()
            assert self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')") is None
            creates = self.create_requests()
            assert len(creates) == create_before + 1
            assert creates[-1]['path'] == self.store_api_prefix + '/api/orders/create', creates[-1]['path']
            assert creates[-1]['create'].get('isStorePro') is True
            assert creates[-1]['create'].get('memberProof') == f'{guard_oid}.{TOKEN}'
            assert creates[-1]['create']['returnUrl'] == self.root + 'store/'
            assert len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', PAY_ORDERS_KEY)) == pay_before
            assert '/fixture/' not in self.p.url
            self.save('guard-403-online-refresh', CHECKOUT)
            self.p.wait_for_timeout(350)
            assert len(self.create_requests()) == create_before + 1, 'must not auto-retry create'
            assert '/fixture/' not in self.p.url
            self.click('#co-go-pay-btn')
            self.p.wait_for_url('**/fixture/chatgpt-plus')
            creates = self.create_requests()
            assert len(creates) == create_before + 2
            body = creates[-1]['create']
            assert creates[-1]['path'] == self.store_api_prefix + '/api/orders/create'
            assert body['returnUrl'] == self.root + 'store/' and body.get('bizType') == 'store'
            assert not body.get('memberProof') and not body.get('isStorePro'), body
            assert body['skuId'] == 'chatgpt-plus' and body.get('quantity', 1) == 1
            assert self.responses['LOCAL-chatgpt-plus'][1]['amount'] == '168'
            self.go('store/')

        # 5) 服务端返回金额与页面核对金额不一致：不静默保存/进入下一步，刷新报价标注重新确认
        mismatch_oid = 'EC-GUARD-MISMATCH'
        self.seed_store_annual(mismatch_oid, active=True)
        self.go('store/', fresh=True)
        self.store_lookup_post(mismatch_oid, TOKEN)
        expect(self.l('#store-active-bar')).to_be_visible()
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥138')
        stored_before = len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE))
        manual_before = len(self.manual_requests())
        self.store_manual_mismatch_amount = 168
        self.submit_manual_checkout()
        expect(self.l('#co-step1-error')).to_contain_text('不一致')
        expect(self.l('#co-step1-error')).to_contain_text('本次未保存订单')
        expect(self.l('#co-step1-error')).to_contain_text('重新核对')
        expect(self.l('#co-total-label')).to_contain_text('报价已刷新，请重新核对确认')
        expect(self.l('#checkout-step-2')).to_be_hidden()
        expect(self.l('#co-total-val')).to_have_text('¥138')
        calls = self.manual_requests()
        assert len(calls) == manual_before + 1
        assert calls[-1]['store_manual']['expectedAmount'] == 138
        assert len(self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)) == stored_before
        assert 'SO-MISMATCH-' not in json.dumps(self.p.evaluate('() => Object.values(localStorage)'), ensure_ascii=False)
        self.save('guard-amount-mismatch-reconfirm', CHECKOUT)
        self.p.wait_for_timeout(350)
        assert len(self.manual_requests()) == manual_before + 1, 'must not auto-retry after amount mismatch'
        self.store_manual_mismatch_amount = None
        self.submit_manual_checkout()
        expect(self.l('#checkout-step-2')).to_be_visible()
        calls = self.manual_requests()
        assert len(calls) == manual_before + 2
        req = calls[-1]['store_manual']
        assert type(req['expectedAmount']) in (int, float) and req['expectedAmount'] == 138, req
        assert req.get('memberProof') == f'{mismatch_oid}.{TOKEN}', req
        assert req['requestId'] != calls[-2]['store_manual']['requestId']
        order = self.last_store_order()
        assert order['amount'] == 138 and order['memberPriced'] is True
        expect(self.l('#checkout-step-2')).to_contain_text('¥138')
        expect(self.l('#checkout-step-2')).to_contain_text(order['orderId'])
        saved = self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)
        assert any(o['orderId'] == order['orderId'] and o['amount'] == 138 for o in saved)
        assert 'SO-MISMATCH-' not in json.dumps(saved, ensure_ascii=False)
        self.save('guard-amount-mismatch-reconfirmed', CHECKOUT)
        self.p.keyboard.press('Escape')

        # 6) 售后登记本身不撤权：年卡订单登记售后且服务端仍 active 时，权益与会员价保持
        after_oid = 'EC-GUARD-AFTERSALE'
        self.seed_store_annual(after_oid, active=True, status='PAID', fulfillment='AFTER_SALE')
        self.go('store/', fresh=True)
        member_before = len(self.store_member_calls())
        self.store_lookup_post(after_oid, TOKEN)
        expect(self.l('.store-lookup-card')).to_contain_text('已收款 · 售后登记中（未撤权，以实际权益与退款为准）')
        expect(self.l('.store-lookup-card')).to_contain_text('售后登记中（不代表撤权，以实际权益与退款为准）')
        expect(self.l('.store-lookup-card')).to_contain_text('已收款（订单售后登记中）')
        expect(self.l('.store-lookup-card')).not_to_contain_text('已撤权')
        expect(self.l('#store-active-bar')).to_be_visible()
        assert len(self.store_member_calls()) == member_before + 1
        state = json.loads(self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')"))
        assert state['source'] == 'store_api_member' and state['memberProof'] == f'{after_oid}.{TOKEN}'
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥138')
        manual_before = len(self.manual_requests())
        self.submit_manual_checkout()
        expect(self.l('#checkout-step-2')).to_be_visible()
        calls = self.manual_requests()
        assert len(calls) == manual_before + 1
        req = calls[-1]['store_manual']
        assert req['expectedAmount'] == 138 and req.get('memberProof') == f'{after_oid}.{TOKEN}', req
        order = self.last_store_order()
        assert order['amount'] == 138 and order['memberPriced'] is True
        expect(self.l('#checkout-step-2')).to_contain_text('¥138')
        self.save('guard-after-sale-keeps-member', CHECKOUT)
        self.p.keyboard.press('Escape')
        self.store_orders[after_oid]['fulfillmentStatus'] = 'UNFULFILLED'

        if self.buy_online:
            # 7a) 商店在线支付回跳（代充商品）：订单状态与查单走商店 API 地址，忽略 payApi 覆盖
            self.go('store/', fresh=True)
            expect(self.l('#store-active-bar')).to_be_hidden()
            self.click(BUY)
            self.click('#co-go-pay-btn')
            self.p.wait_for_url('**/fixture/chatgpt-plus')
            pay_orders = self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', PAY_ORDERS_KEY)
            assert any(o['orderNo'] == 'LOCAL-chatgpt-plus' and o.get('bizType') == 'store'
                       and o.get('queryToken') == TOKEN for o in pay_orders), pay_orders
            req_start = len(self.requests)
            self.go('store/?orderNo=LOCAL-chatgpt-plus&payApi=' + HOST + self.payment_api_prefix)
            expect(self.l('#store-lookup-result')).to_be_visible()
            expect(self.l('.store-lookup-card')).to_contain_text('LOCAL-chatgpt-plus')
            expect(self.l('.store-lookup-card')).to_contain_text('待人工核对')
            status_reqs = [r for r in self.requests[req_start:] if 'lookup' in r and r['lookup'] == 'LOCAL-chatgpt-plus']
            assert status_reqs, self.requests[req_start:]
            assert status_reqs[-1]['path'] == self.store_api_prefix + '/api/orders/status', status_reqs[-1]
            lookup_reqs = [r for r in self.requests[req_start:] if 'store_lookup' in r]
            assert lookup_reqs and lookup_reqs[-1]['store_lookup'] == {
                'orderId': 'LOCAL-chatgpt-plus', 'queryToken': TOKEN}
            assert lookup_reqs[-1]['path'] == self.store_api_prefix + '/api/store/lookup', lookup_reqs[-1]
            assert not any('create' in r for r in self.requests[req_start:])
            self.save('online-return-pending', '#store-lookup')

        if self.store_pro_online:
            # 7b) 商店在线支付回跳（商店 Pro 年卡）：订单状态、查单与会员恢复全部走商店 API 地址
            self.go('store/', fresh=True)
            self.click(GATE)
            expect(self.l('#store-pro-alipay-btn')).to_be_visible()
            self.click('#store-pro-alipay-btn')
            self.p.wait_for_url('**/fixture/store-pro')
            pay_orders = self.p.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', PAY_ORDERS_KEY)
            assert any(o['orderNo'] == 'LOCAL-store-pro' and o.get('bizType') == 'store'
                       and o.get('queryToken') == TOKEN for o in pay_orders), pay_orders
            annual_online = self.store_orders['LOCAL-store-pro']
            assert annual_online['queryToken'] == TOKEN
            self.responses['LOCAL-store-pro'] = (200, dict(
                ok=True, mode='sandbox', orderNo='LOCAL-store-pro', status='PAID',
                skuId='store-pro', bizType='store', amount='29.00', activationCode='STORE-PRO-TEST'))
            annual_online.update(status='PAID', fulfillmentStatus='UNFULFILLED',
                                 memberActive=True, expiresAt='2027-12-17T00:00:00.000Z')
            req_start = len(self.requests)
            member_before = len(self.store_member_calls())
            self.go('store/?orderNo=LOCAL-store-pro&payApi=off')
            expect(self.l('#store-active-bar')).to_be_visible()
            self.wait_member_calls(member_before + 1)
            expect(self.l('.store-lookup-member')).to_contain_text('已恢复')
            status_reqs = [r for r in self.requests[req_start:] if 'lookup' in r and r['lookup'] == 'LOCAL-store-pro']
            assert status_reqs, self.requests[req_start:]
            assert status_reqs[-1]['path'] == self.store_api_prefix + '/api/orders/status', status_reqs[-1]
            lookup_reqs = [r for r in self.requests[req_start:] if 'store_lookup' in r]
            assert lookup_reqs and lookup_reqs[-1]['store_lookup'] == {
                'orderId': 'LOCAL-store-pro', 'queryToken': TOKEN}
            assert lookup_reqs[-1]['path'] == self.store_api_prefix + '/api/store/lookup', lookup_reqs[-1]
            member_req = [r for r in self.requests[req_start:] if 'store_member' in r][-1]
            assert member_req['path'] == self.store_api_prefix + '/api/store/member', member_req
            assert member_req['store_member'] == {'orderId': 'LOCAL-store-pro', 'queryToken': TOKEN}
            state = json.loads(self.p.evaluate("localStorage.getItem('ecom_space_store_pro_v2')"))
            assert state['source'] == 'store_api_member' and state['orderNo'] == 'LOCAL-store-pro'
            assert state['memberProof'] == f'LOCAL-store-pro.{TOKEN}'
            self.click(BUY)
            expect(self.l('#co-total-val')).to_have_text('¥138')
            self.p.keyboard.press('Escape')
            self.save('online-return-member-restored', '#store-lookup')

        self.store_clock_expiry_checks()

    def wait_page(self, page, predicate, message, timeout=5):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                if predicate():
                    return
            except Exception:
                pass
            page.wait_for_timeout(50)
        assert predicate(), message

    def open_clock_page(self, now, member):
        # page.clock.set_fixed_time 会影响同一 BrowserContext 内的所有页面；时钟用例必须使用独立 context，
        # 避免冻结后续非时钟回归的主页面计时器。
        mobile = self.device == 'mobile'
        w, h = DEVICES[self.device]
        ctx = self.browser.new_context(
            viewport=dict(width=w, height=h), has_touch=mobile, is_mobile=mobile,
            device_scale_factor=2 if mobile else 1, service_workers='block', locale='zh-CN')
        ctx.route('**/*', self.serve)
        page = ctx.new_page()
        page.set_default_timeout(4500)
        page.on('pageerror', lambda err: self.errors.append(str(err)))
        page.clock.set_fixed_time(now)
        member_json = json.dumps(member, ensure_ascii=False)
        script = (
            "if (location.protocol === 'http:' || location.protocol === 'https:') {"
            f"localStorage.removeItem({json.dumps(STORE)});"
            f"localStorage.removeItem({json.dumps(PAY_ORDERS_KEY)});"
            f"localStorage.removeItem({json.dumps('ecom_space_store_pro_v2')});"
            f"const seeded = {member_json};"
            f"if (seeded) localStorage.setItem({json.dumps('ecom_space_store_pro_v2')}, JSON.stringify(seeded));"
            "}"
        )
        page.add_init_script(script)
        return ctx, page

    @staticmethod
    def clock_member_state(oid, expires):
        return {
            'verified': True,
            'orderNo': oid,
            'source': 'store_api_member',
            'activatedAt': '2026-01-01T00:00:00Z',
            'queryToken': TOKEN,
            'memberProof': f'{oid}.{TOKEN}',
            'expiresAt': expires,
        }

    def store_clock_expiry_checks(self):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        if self.buy_online:
            self.clock_expiry_case(now, '#co-go-pay-btn', True, 'online')
            self.clock_expiry_case(now, '#co-manual-submit-btn', False, 'online-fallback')
        else:
            self.clock_expiry_case(now, '#co-go-pay-btn', False, 'manual')
        self.store_async_refresh_case(now)

    def clock_expiry_case(self, now, button_selector, online, label):
        oid = 'EC-CLOCK-EXPIRY-' + label.upper()
        expires = (now + timedelta(minutes=5)).isoformat()
        self.seed_store_annual(oid, active=True, expires=expires)
        ctx, page = self.open_clock_page(now, self.clock_member_state(oid, expires))
        try:
            member_before = len(self.store_member_calls())
            page.goto(self.root + 'store/')
            self.wait_page(page, lambda: page.locator('body').is_visible(), 'store body')
            self.wait_page(page, lambda: len(self.store_member_calls()) > member_before, 'boot member revalidate')
            self.wait_page(page, lambda: page.locator('#store-active-bar').is_visible(), 'active bar restored')
            page.locator(BUY).click()
            self.wait_page(
                page,
                lambda: page.locator('#co-total-val').inner_text().strip() == '¥138',
                'member quote 138',
            )
            # 页面时钟越过会员到期时间（服务端夹具仍按真实时钟返回 active，模拟仅本机时钟已过期）
            page.clock.set_fixed_time(now + timedelta(minutes=6))
            manual_before = len(self.manual_requests())
            create_before = len(self.create_requests())
            stored_before = len(page.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE))
            pay_before = len(page.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', PAY_ORDERS_KEY))
            page.locator(button_selector).click()
            page.wait_for_timeout(250)
            assert len(self.manual_requests()) == manual_before, self.manual_requests()[-1:]
            assert len(self.create_requests()) == create_before, self.create_requests()[-1:]
            assert len(page.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)) == stored_before
            assert len(page.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', PAY_ORDERS_KEY)) == pay_before
            assert page.locator('#co-total-val').inner_text().strip() == '¥168', 'quote must refresh to 168'
            assert page.locator('#co-prod-price').inner_text().strip() == '¥168'
            label_text = page.locator('#co-total-label').inner_text()
            assert '报价已刷新，请重新核对确认' in label_text, label_text
            err = page.locator('#co-step1-error').inner_text()
            assert '页面报价已变化' in err and '重新核对并确认' in err and '未重新确认不会创建新订单' in err, err
            assert page.evaluate("document.getElementById('checkout-step-2').hidden") is True
            assert page.evaluate("key => localStorage.getItem(key)", 'ecom_space_store_pro_v2') is None
            assert page.locator('#store-active-bar').is_hidden()
            # 第二次明确点击后才按更新后的 168 常规价创建订单（无会员凭证）
            page.locator(button_selector).click()
            if online:
                self.wait_page(page, lambda: '/fixture/chatgpt-plus' in page.url, 'online redirect after reconfirm')
                creates = self.create_requests()
                assert len(creates) == create_before + 1, creates[-2:]
                rec = creates[-1]
                assert rec['path'] == self.store_api_prefix + '/api/orders/create', rec['path']
                body = rec['create']
                assert body['skuId'] == 'chatgpt-plus' and body.get('quantity', 1) == 1, body
                assert not body.get('memberProof') and not body.get('isStorePro'), body
                assert body['returnUrl'] == self.root + 'store/' and body.get('bizType') == 'store', body
                assert self.responses['LOCAL-chatgpt-plus'][1]['amount'] == '168'
                assert len(self.manual_requests()) == manual_before
            else:
                self.wait_page(
                    page,
                    lambda: page.evaluate("!document.getElementById('checkout-step-2').hidden"),
                    'manual step2 visible',
                )
                calls = self.manual_requests()
                assert len(calls) == manual_before + 1, calls[-2:]
                rec = calls[-1]
                assert rec['path'] == self.store_api_prefix + '/api/store/manual', rec['path']
                body = rec['store_manual']
                assert body['skuId'] == 'chatgpt-plus' and body['quantity'] == 1, body
                assert body['expectedAmount'] == 168, body
                assert 'memberProof' not in body, body
                order = self.last_store_order()
                assert order['amount'] == 168 and order['memberPriced'] is False
                assert len(self.create_requests()) == create_before
                text = page.locator('#checkout-step-2').inner_text()
                assert '¥168' in text and order['orderId'] in text, text
            print(self.device, 'clock-expiry-' + label, flush=True)
        finally:
            ctx.close()

    def store_async_refresh_case(self, now):
        label = 'online' if self.store_online else 'manual'
        oid = 'EC-CLOCK-ASYNC-' + label.upper()
        expires = (now + timedelta(minutes=5)).isoformat()
        self.seed_store_annual(oid, active=True, expires=expires)
        ctx, page = self.open_clock_page(now, self.clock_member_state(oid, expires))
        try:
            member_before = len(self.store_member_calls())
            page.goto(self.root + 'store/')
            self.wait_page(page, lambda: page.locator('body').is_visible(), 'store body')
            self.wait_page(page, lambda: len(self.store_member_calls()) > member_before, 'boot member revalidate')
            self.wait_page(page, lambda: page.locator('#store-active-bar').is_visible(), 'active bar restored')
            page.locator(BUY).click()
            self.wait_page(
                page,
                lambda: page.locator('#co-total-val').inner_text().strip() == '¥138',
                'member quote 138',
            )
            page.clock.set_fixed_time(now + timedelta(minutes=6))
            page.locator('#co-go-pay-btn').click()
            page.wait_for_timeout(200)
            manual_before = len(self.manual_requests())
            create_before = len(self.create_requests())
            assert page.locator('#co-total-val').inner_text().strip() == '¥168'
            err = page.locator('#co-step1-error').inner_text()
            assert '页面报价已变化' in err and '未重新确认不会创建新订单' in err, err

            # 异步查单恢复会员权益：页面报价从 168 变回 138，不得吞掉“待重新确认”状态
            self.store_orders[oid]['expiresAt'] = (now + timedelta(minutes=36)).isoformat()
            self.store_orders[oid]['memberActive'] = True
            member_before = len(self.store_member_calls())
            page.evaluate("""([oid, token]) => {
              const order = document.getElementById('store-lookup-order-id');
              const tok = document.getElementById('store-lookup-token');
              const form = document.getElementById('store-lookup-form');
              if (order) order.value = oid;
              if (tok) tok.value = token;
              if (form) form.requestSubmit();
            }""", [oid, TOKEN])
            self.wait_page(page, lambda: len(self.store_member_calls()) > member_before, 'async member refresh')
            self.wait_page(
                page,
                lambda: page.locator('#co-total-val').inner_text().strip() == '¥138',
                'async quote back to 138',
            )
            assert page.locator('#store-active-bar').is_visible()
            label_text = page.locator('#co-total-label').inner_text()
            assert '报价已刷新，请重新核对确认' in label_text, label_text
            err = page.locator('#co-step1-error').inner_text()
            assert '重新核对并确认' in err and '未重新确认不会创建新订单' in err, err
            assert page.evaluate("document.getElementById('checkout-step-2').hidden") is True
            stored_after_lookup = len(page.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE))
            pay_after_lookup = len(page.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', PAY_ORDERS_KEY))

            # 旧报价 168 的确认不能复用于异步变化后的 138 报价：再次点击必须零建单并重新武装
            page.locator('#co-go-pay-btn').click()
            page.wait_for_timeout(250)
            assert len(self.manual_requests()) == manual_before, self.manual_requests()[-1:]
            assert len(self.create_requests()) == create_before, self.create_requests()[-1:]
            assert len(page.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', STORE)) == stored_after_lookup
            assert len(page.evaluate('key => JSON.parse(localStorage.getItem(key) || "[]")', PAY_ORDERS_KEY)) == pay_after_lookup
            assert page.locator('#co-total-val').inner_text().strip() == '¥138'
            err = page.locator('#co-step1-error').inner_text()
            assert '确认期间再次更新' in err and '重新核对并确认' in err and '未重新确认不会创建新订单' in err, err
            assert page.evaluate("document.getElementById('checkout-step-2').hidden") is True

            # 第三次明确确认后才按最新 138 会员价创建订单，并携带有效会员凭证
            page.locator('#co-go-pay-btn').click()
            if self.buy_online:
                self.wait_page(page, lambda: '/fixture/chatgpt-plus' in page.url, 'online redirect after reconfirm')
                creates = self.create_requests()
                assert len(creates) == create_before + 1, creates[-2:]
                rec = creates[-1]
                assert rec['path'] == self.store_api_prefix + '/api/orders/create', rec['path']
                body = rec['create']
                assert body['skuId'] == 'chatgpt-plus' and body.get('quantity', 1) == 1, body
                assert body.get('isStorePro') is True and body.get('memberProof') == f'{oid}.{TOKEN}', body
                assert body['returnUrl'] == self.root + 'store/' and body.get('bizType') == 'store', body
                assert self.responses['LOCAL-chatgpt-plus'][1]['amount'] == '138'
                assert len(self.manual_requests()) == manual_before
            else:
                self.wait_page(
                    page,
                    lambda: page.evaluate("!document.getElementById('checkout-step-2').hidden"),
                    'manual step2 visible',
                )
                calls = self.manual_requests()
                assert len(calls) == manual_before + 1, calls[-2:]
                rec = calls[-1]
                assert rec['path'] == self.store_api_prefix + '/api/store/manual', rec['path']
                body = rec['store_manual']
                assert body['skuId'] == 'chatgpt-plus' and body['quantity'] == 1, body
                assert body['expectedAmount'] == 138 and body.get('memberProof') == f'{oid}.{TOKEN}', body
                order = self.last_store_order()
                assert order['amount'] == 138 and order['memberPriced'] is True
                assert len(self.create_requests()) == create_before
                text = page.locator('#checkout-step-2').inner_text()
                assert '¥138' in text and order['orderId'] in text, text
            print(self.device, 'clock-async-refresh-' + label, flush=True)
        finally:
            ctx.close()

    def store_shared_link_checks(self):
        self.go('store/', fresh=True)
        req_start = len(self.requests)
        self.click('.store-pay-result-link')
        self.p.wait_for_timeout(150)
        u = urlsplit(self.p.url)
        assert u.path == urlsplit(self.root + 'store/').path, self.p.url
        assert u.fragment == 'store-lookup', self.p.url
        expect(self.l('#store-lookup')).to_be_visible()
        new_reqs = self.requests[req_start:]
        assert not any(
            ('lookup' in r or 'create' in r or 'store_manual' in r or 'store_lookup' in r or 'store_member' in r)
            for r in new_reqs
        ), new_reqs
        self.save('store-top-link-stays', '#store-lookup', shot=False)

    def store_result_guide_checks(self):
        oid = 'EC-PAY-STORE'
        order = {
            'orderNo': oid,
            'queryToken': TOKEN,
            'skuId': 'chatgpt-plus',
            'skuTitle': 'ChatGPT Plus 官方月度代充',
            'bizType': 'store',
            'quantity': 1,
            'amount': '168.00',
            'status': 'PENDING',
            'mode': 'production',
            'returnUrl': self.root + 'store/',
            'createdAt': '2026-01-01T00:00:00.000Z',
        }
        self.responses[oid] = (200, dict(
            ok=True, mode='production', orderNo=oid, status='PENDING', quantity=1,
            amount='168.00', skuTitle='本地样例', bizType='store', skuId='chatgpt-plus', isStorePro=False))
        self.store_orders[oid] = dict(
            orderId=oid, skuId='chatgpt-plus', quantity=1, amount=168,
            status='PENDING', fulfillmentStatus='UNFULFILLED', queryToken=TOKEN,
            memberActive=False, memberPriced=False,
            created=dict(orderId=oid, queryToken=TOKEN, amount=168, status='PENDING'))

        def api_calls_since(start):
            return [
                r for r in self.requests[start:]
                if any(k in r for k in ('lookup', 'create', 'store_lookup', 'store_member', 'store_manual', 'redeem'))
            ]

        self.go('pay/result/' + self.pay_query(), fresh=True)
        self.p.evaluate(
            "([key, order]) => localStorage.setItem(key, JSON.stringify([order]))",
            [PAY_ORDERS_KEY, order],
        )
        self.p.reload()
        expect(self.l('#recent-orders-list')).to_contain_text(oid)
        expect(self.l('.recent-order-row')).to_contain_text('去商店查单')
        expect(self.l('.recent-order-row')).to_contain_text('独立商店订单：请前往独立商店查单')

        req_start = len(self.requests)
        self.click(f'[data-select-order="{oid}"]')
        expect(self.l('#status-title')).to_contain_text('该订单为独立商店订单，请前往独立商店查单')
        expect(self.l('#status-message')).to_contain_text('主站不查询该订单')
        expect(self.l('#act-store-lookup-btn')).to_be_visible()
        href = self.l('#act-store-lookup-btn').get_attribute('href') or ''
        assert href == self.base + 'store/?orderNo=' + oid, href
        expect(self.l('#act-refresh-btn')).to_be_hidden()
        assert api_calls_since(req_start) == [], self.requests[req_start:]

        self.p.fill('#manual-order-no', oid)
        self.p.fill('#manual-query-token', TOKEN)
        req_start = len(self.requests)
        self.click('#manual-submit-btn')
        self.p.wait_for_timeout(150)
        expect(self.l('#status-title')).to_contain_text('该订单为独立商店订单，请前往独立商店查单')
        expect(self.l('#act-store-lookup-btn')).to_be_visible()
        assert api_calls_since(req_start) == [], self.requests[req_start:]

        req_start = len(self.requests)
        self.go('pay/result/?orderNo=' + oid + '&payApi=' + HOST + self.payment_api_prefix)
        expect(self.l('#status-title')).to_contain_text('该订单为独立商店订单，请前往独立商店查单')
        expect(self.l('#act-store-lookup-btn')).to_be_visible()
        expect(self.l('#act-refresh-btn')).to_be_hidden()
        assert api_calls_since(req_start) == [], self.requests[req_start:]
        self.save('pay-result-store-order-guide', '#pay-status-card', shot=False)

        req_start = len(self.requests)
        self.click('#act-store-lookup-btn')
        store_path = urlsplit(self.root + 'store/').path
        self.p.wait_for_url(
            lambda url: urlsplit(url).path == store_path
            and parse_qs(urlsplit(url).query).get('orderNo') == [oid]
        )
        expect(self.l('#store-lookup')).to_be_visible()
        if self.store_api:
            self.wait_page(
                self.p,
                lambda: any(
                    'store_lookup' in r and r['store_lookup']['orderId'] == oid
                    for r in self.requests[req_start:]
                ),
                'store lookup after guide link',
            )
            self.wait_page(self.p, lambda: self.l('#store-lookup-result').is_visible(), 'store lookup result visible')
            expect(self.l('.store-lookup-card')).to_contain_text(oid)
            new_reqs = self.requests[req_start:]
            status_reqs = [r for r in new_reqs if 'lookup' in r and r['lookup'] == oid]
            assert status_reqs, new_reqs
            assert all(r['path'] == self.store_api_prefix + '/api/orders/status' for r in status_reqs), status_reqs
            lookup_reqs = [r for r in new_reqs if 'store_lookup' in r]
            assert lookup_reqs and lookup_reqs[-1]['path'] == self.store_api_prefix + '/api/store/lookup', lookup_reqs
            assert not any('create' in r for r in new_reqs), new_reqs
            assert all(r['path'].startswith(self.store_api_prefix + '/api/') for r in new_reqs), new_reqs
        else:
            assert api_calls_since(req_start) == [], self.requests[req_start:]
        self.save('pay-result-store-guide-back-in-store', '#store-lookup', shot=False)

    def content(self):
        self.go('', fresh=True)
        expect(self.l('button[data-tier=free]')).to_contain_text('免费使用或阅读（8）')
        expect(self.l('button[data-tier=pro]')).to_contain_text('会员专享（1）')
        assert len(json.loads(self.l('#catalog-data').text_content())) == 9
        for word, count in [('退货', 1), ('开源', 2), ('无此条目', 0)]:
            self.p.fill('#global-search', word)
            expect(self.l('.index-row:visible')).to_have_count(count)
            if not count:
                expect(self.l('#result-summary')).not_to_contain_text('点击任意')
                expect(self.l('#empty-reset-btn')).to_contain_text('9')
            self.save('search-' + str(count), '#result-summary')
        self.click('#empty-reset-btn')
        self.p.fill('#global-search', 'job-hunter-ops')
        self.l('.index-row:visible .row-title').first.click()
        expect(self.l('#resource-drawer')).to_be_visible()
        self.save('drawer', '#resource-drawer')
        self.click('#resource-drawer [data-open-pro-modal]')
        expect(self.l(MODAL)).to_be_visible()
        self.save('drawer-plan', MODAL, False)
        for role, count in dict(ops=10, anchor=2, design=4, finance=5, cs=3).items():
            self.go('roles/' + role + '/')
            expect(self.l('.asset-row')).to_have_count(count)
            expect(self.l('.axiom-card')).to_have_count(6 if role == 'ops' else 0)
            if role == 'ops':
                expect(self.l('main')).to_contain_text('电商运营诊断 Skill 的 6 项交付标准')
            if role == 'anchor':
                expect(self.l('main')).to_contain_text('整理直播经历')
                expect(self.l('main')).not_to_contain_text('深度方法指南')
            self.save(role, 'h1', False, count=count)
        for page, phrase in [
            ('articles/high-return-profit-stop-bleeding/', '1,034.80'),
            ('articles/inventory-turnover-cashflow/', '交期 20 天'),
            ('articles/pdp-first-three-screens/', '先扫读'),
            ('articles/qianchuan-juguang-review-sop/', '样本不足'),
            ('articles/private-domain-ltv-playbook/', '每单毛利'),
            ('playbooks/career-job-hunt-loop/', 'DeepSeek'),
            ('playbooks/monday-ad-review/', '判断依据和待补数据'),
            ('submit/', '审核并确认可用'),
        ]:
            self.go(page)
            expect(self.l('main')).to_contain_text(phrase)
        self.go('skills/personal-memory/')
        assert 'DeepSeek' in self.l('meta[name=description]').get_attribute('content')
        self.go('playbooks/career-job-hunt-loop/')
        expect(self.l('main')).to_contain_text('记忆默认在本机保存')
        expect(self.l('main')).to_contain_text('DeepSeek')
        assert '也不上传隐私数据' not in self.l('main').inner_text()
        self.save('privacy-qualified', 'main')
        self.go('tools/roi-calculator/')
        expect(self.l('#roi-profit')).to_have_text('¥8.96')
        self.click('[data-preset=womenswear]')
        expect(self.l('#roi-profit')).to_contain_text('0.46')
        self.click('#roi-save-btn')
        self.click('[data-preset=beauty]')
        self.click('[data-history-apply]')
        expect(self.l('#roi-profit')).to_contain_text('0.46')
        self.save('roi-history', '#roi-profit')
        self.l('#roi-history-table-wrap').scroll_into_view_if_needed()
        self.save('roi-history-table', '#roi-history-table-wrap')
        if self.device == 'mobile':
            table = self.p.evaluate("""() => {
              const wrap = document.getElementById('roi-history-table-wrap');
              const buttons = [...document.querySelectorAll('#roi-history-body .hist-btn')];
              return {
                overflow: wrap.scrollWidth - wrap.clientWidth,
                buttons: buttons.map(b => { const r = b.getBoundingClientRect(); return {left: r.left, right: r.right, width: r.width}; })
              };
            }""")
            assert table['overflow'] <= 1, table
            assert len(table['buttons']) == 2, table
            for btn in table['buttons']:
                assert btn['left'] >= 0 and btn['right'] <= 390.5 and btn['width'] >= 40, btn
            self.save('roi-history-mobile-actions', '#roi-history-table-wrap')

    def regressions(self):
        # 1) Real deadline crossing without reload/event must switch prices promptly.
        self.go('', fresh=True)
        deadline = self.p.evaluate("""key => {
          const deadline = Date.now() + 3000;
          localStorage.setItem(key, String(deadline - 86400000));
          return deadline;
        }""", PROMO_KEY)
        self.p.wait_for_function("() => document.querySelector('.top-strip')?.innerText.includes('¥99')", timeout=2000)
        self.p.wait_for_function(
            "() => document.querySelector('#pro-eb-plan-price')?.textContent.trim() === '¥299'",
            timeout=7000)
        observed = self.p.evaluate('() => Date.now()')
        assert -100 <= observed - deadline < 500, observed - deadline
        expect(self.l('.top-strip')).not_to_contain_text('¥99', use_inner_text=True)
        self.assert_promo_expired_attrs()
        self.save('regression-countdown-expired', '.top-strip')

        # 2-4) Store online checkout races only exist when store online payment is enabled.
        if self.buy_online and self.store_pro_online:
            # 2) Store checkout: delayed ¥168 response after switching to ¥29 bundle must not redirect.
            self.go('store/?payApi=' + HOST, fresh=True)
            self.click(BUY)
            expect(self.l('#co-prod-price')).to_have_text('¥168')
            expect(self.l('#co-total-val')).to_have_text('¥168')
            count = self.create_count()
            self.hold_create(ignore_abort=True)
            self.click('#co-go-pay-btn')
            expect(self.l('#co-go-pay-btn')).to_be_disabled()
            self.p.wait_for_function('() => window.__heldCreates.length === 1')
            self.p.wait_for_timeout(120)
            assert self.create_count() == count + 1, self.requests
            count += 1
            self.click('input[value=bundle]')
            expect(self.l('#co-total-val')).to_have_text('¥29')
            expect(self.l('#co-prod-price')).to_contain_text('常规价 ¥168')
            expect(self.l('#co-bundle-title')).to_contain_text('常规价 ¥168')
            expect(self.l('#co-go-pay-btn')).to_be_enabled()
            expect(self.l('#co-go-pay-btn')).to_contain_text('¥29')
            self.p.evaluate('() => window.__heldCreates[0].release()')
            self.p.wait_for_timeout(300)
            assert '/fixture/' not in self.p.url, self.p.url
            assert self.create_count() == count, self.requests
            assert not any('LOCAL-chatgpt-plus' in (v or '') for v in self.p.evaluate('() => Object.values(localStorage)'))
            expect(self.l('#co-go-pay-btn')).to_be_enabled()
            self.save('regression-stale-bundle', CHECKOUT)
            self.unhold_create()
            self.create('store-pro', '#co-go-pay-btn')
            assert self.requests[-1]['create']['skuId'] == 'store-pro'

        if self.buy_online:
            # 3) Store checkout: delayed response after changing quantity must not redirect.
            self.go('store/?payApi=' + HOST, fresh=True)
            self.click(BUY)
            count = self.create_count()
            self.hold_create(ignore_abort=True)
            self.click('#co-go-pay-btn')
            self.p.wait_for_function('() => window.__heldCreates.length === 1')
            self.p.wait_for_timeout(120)
            assert self.create_count() == count + 1, self.requests
            count += 1
            self.click('#co-qty-inc')
            expect(self.l('#co-qty-val')).to_have_text('2')
            expect(self.l('#co-total-val')).to_have_text('¥336')
            expect(self.l('#co-prod-price')).to_have_text('¥168')
            expect(self.l('#co-go-pay-btn')).to_contain_text('¥336')
            expect(self.l('#co-go-pay-btn')).to_be_enabled()
            self.p.evaluate('() => window.__heldCreates[0].release()')
            self.p.wait_for_timeout(300)
            assert '/fixture/' not in self.p.url, self.p.url
            assert self.create_count() == count, self.requests
            assert not any('LOCAL-chatgpt-plus' in (v or '') for v in self.p.evaluate('() => Object.values(localStorage)'))
            expect(self.l('#co-go-pay-btn')).to_be_enabled()
            self.save('regression-stale-qty', CHECKOUT)
            self.unhold_create()
            self.create('chatgpt-plus', '#co-go-pay-btn', quantity=2)
            last = self.requests[-1]['create']
            assert last['skuId'] == 'chatgpt-plus' and last['quantity'] == 2 and not last['isStorePro']

            # 4) Store checkout: closing and reopening must not reuse or duplicate the old request.
            self.go('store/?payApi=' + HOST, fresh=True)
            self.click(BUY)
            count = self.create_count()
            self.hold_create(ignore_abort=True)
            self.click('#co-go-pay-btn')
            self.p.wait_for_function('() => window.__heldCreates.length === 1')
            self.p.wait_for_timeout(120)
            assert self.create_count() == count + 1, self.requests
            count += 1
            self.p.keyboard.press('Escape')
            expect(self.l(CHECKOUT)).to_be_hidden()
            self.p.evaluate('() => window.__heldCreates[0].release()')
            self.p.wait_for_timeout(300)
            assert '/fixture/' not in self.p.url, self.p.url
            assert self.create_count() == count, self.requests
            assert not any('LOCAL-chatgpt-plus' in (v or '') for v in self.p.evaluate('() => Object.values(localStorage)'))
            self.unhold_create()
            self.click(BUY)
            expect(self.l(CHECKOUT)).to_be_visible()
            expect(self.l('#co-total-val')).to_have_text('¥168')
            expect(self.l('#co-go-pay-btn')).to_be_enabled()
            self.save('regression-reopen', CHECKOUT)
            self.create('chatgpt-plus', '#co-go-pay-btn')
        elif self.store_pro_online:
            # Default allowlist (store-pro only): closing and reopening ProModal while pending must not redirect.
            self.go('store/?payApi=' + HOST, fresh=True)
            self.click(GATE)
            count = self.create_count()
            self.hold_create(ignore_abort=True)
            self.click('#store-pro-alipay-btn')
            self.p.wait_for_function('() => window.__heldCreates.length === 1')
            self.p.wait_for_timeout(120)
            assert self.create_count() == count + 1, self.requests
            count += 1
            self.p.keyboard.press('Escape')
            expect(self.l('#store-pro-modal')).to_be_hidden()
            self.p.evaluate('() => window.__heldCreates[0].release()')
            self.p.wait_for_timeout(300)
            assert '/fixture/' not in self.p.url, self.p.url
            assert self.create_count() == count, self.requests
            assert not any('LOCAL-store-pro' in (v or '') for v in self.p.evaluate('() => Object.values(localStorage)'))
            self.unhold_create()
            self.click(GATE)
            expect(self.l('#store-pro-alipay-btn')).to_be_enabled()
            self.save('regression-store-pro-reopen', '#store-pro-modal')
            self.create('store-pro', '#store-pro-alipay-btn')


        # 5) ProModal: delayed response after switching plan must not redirect.
        self.go(self.pay_query(), fresh=True)
        self.click('.top-strip-cta')
        expect(self.l(MODAL)).to_be_visible()
        expect(self.l('#pro-modal-context')).to_contain_text('¥99')
        count = self.create_count()
        self.hold_create(ignore_abort=True)
        self.click('#pro-alipay-submit-btn')
        self.p.wait_for_function('() => window.__heldCreates.length === 1')
        self.p.wait_for_timeout(120)
        assert self.create_count() == count + 1, self.requests
        count += 1
        self.click(YEAR)
        expect(self.l('#pro-modal-context')).to_contain_text('¥199')
        expect(self.l('#pro-alipay-submit-btn')).to_be_enabled()
        expect(self.l('#pro-alipay-submit-btn')).to_contain_text('¥199')
        self.p.evaluate('() => window.__heldCreates[0].release()')
        self.p.wait_for_timeout(300)
        assert '/fixture/' not in self.p.url, self.p.url
        assert self.create_count() == count, self.requests
        assert not any('LOCAL-pro-lifetime' in (v or '') for v in self.p.evaluate('() => Object.values(localStorage)'))
        expect(self.l('#pro-alipay-submit-btn')).to_be_enabled()
        self.save('regression-pro-stale-plan', MODAL)
        self.unhold_create()
        self.create('pro-annual')

        # 6) ProModal: closing and reopening while pending must not redirect later.
        self.go(self.pay_query(), fresh=True)
        self.click('.top-strip-cta')
        expect(self.l(MODAL)).to_be_visible()
        count = self.create_count()
        self.hold_create(ignore_abort=True)
        self.click('#pro-alipay-submit-btn')
        self.p.wait_for_function('() => window.__heldCreates.length === 1')
        self.p.wait_for_timeout(120)
        assert self.create_count() == count + 1, self.requests
        count += 1
        self.p.keyboard.press('Escape')
        expect(self.l(MODAL)).to_be_hidden()
        self.p.evaluate('() => window.__heldCreates[0].release()')
        self.p.wait_for_timeout(300)
        assert '/fixture/' not in self.p.url, self.p.url
        assert self.create_count() == count, self.requests
        assert not any('LOCAL-pro-lifetime' in (v or '') for v in self.p.evaluate('() => Object.values(localStorage)'))
        self.click('.top-strip-cta')
        expect(self.l(MODAL)).to_be_visible()
        expect(self.l('#pro-alipay-submit-btn')).to_be_enabled()
        self.save('regression-pro-reopen', MODAL)

        # 7) Full refund of a store-pro order clears same-order copy, membership, code and links.
        self.go('pay/result/' + self.pay_query(), fresh=True)
        self.lookup('EC-REG-PRO', 'production', 'PAID', sku='store-pro')
        expect(self.l('#code-delivery-box')).to_be_visible()
        expect(self.l('#copy-code-btn')).to_be_visible()
        self.copied('#copy-code-btn', 'TEST-MEMBER')
        expect(self.l('#act-store-activate-btn')).to_be_visible()
        self.save('regression-store-pro-paid', CARD)
        self.click('#act-store-activate-btn')
        expect(self.l('#store-code-input')).to_have_value('TEST-MEMBER')
        self.click('#store-activate-form button[type=submit]')
        expect(self.l('#store-active-bar')).to_be_visible()
        expect(self.l('#orders-list')).to_contain_text('EC-REG-PRO')
        self.save('regression-member-before-refund', '#store-active-bar')
        self.go('pay/result/' + self.pay_query())
        self.lookup('EC-REG-PRO', 'production', 'REFUNDED', sku='store-pro')
        expect(self.l('#status-title')).to_contain_text('已完成退款')
        expect(self.l('#fact-status')).to_have_text('已退款')
        expect(self.l('#code-delivery-box')).to_be_hidden()
        expect(self.l('#copy-code-btn')).to_be_hidden()
        expect(self.l('#act-store-activate-btn')).to_be_hidden()
        assert self.l('#act-store-activate-btn').get_attribute('href') is None
        expect(self.l('#instructions-block')).to_be_hidden()
        assert 'TEST-MEMBER' not in self.l('body').inner_text()
        stored_store = self.p.evaluate("key => JSON.parse(localStorage.getItem(key) || '[]')", STORE)
        assert all(item.get('orderId') != 'EC-REG-PRO' for item in stored_store), stored_store
        assert self.p.evaluate("() => localStorage.getItem('ecom_space_store_pro_v2')") is None
        self.save('regression-refund-result', CARD)
        self.p.once('dialog', lambda d: d.accept())
        self.click('#clear-history-btn')
        expect(self.l('#recent-orders-empty')).to_be_visible()
        expect(self.l('#code-delivery-box')).to_be_hidden()
        expect(self.l('#copy-code-btn')).to_be_hidden()
        assert self.l('#code-value-pre').inner_text() == '—'
        assert 'TEST-MEMBER' not in self.l('body').inner_text()
        self.save('regression-refund-cleared-history', CARD)
        self.go('pay/result/')
        expect(self.l('#recent-orders-empty')).to_be_visible()
        assert 'TEST-MEMBER' not in self.l('body').inner_text()
        self.go('store/')
        expect(self.l('#store-active-bar')).to_be_hidden()
        expect(self.l('#store-orders-badge')).to_have_text('0')
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥168')
        expect(self.l('#co-prod-price')).to_have_text('¥168')
        self.save('regression-refund-store-regular', CHECKOUT)
        self.p.keyboard.press('Escape')
        self.click(GATE)
        self.p.fill('#store-code-input', 'TEST-MEMBER')
        self.click('#store-activate-form button[type=submit]')
        expect(self.l('#store-code-error')).to_contain_text('本机未找到')
        self.save('regression-refund-code-rejected', '#store-pro-modal')
        self.p.keyboard.press('Escape')

        # 8) Refunding another store-pro order must preserve a different valid membership and history clear must not revoke it.
        self.go('pay/result/' + self.pay_query(), fresh=True)
        self.lookup('EC-KEEP-PRO', 'production', 'PAID', sku='store-pro')
        self.click('#act-store-activate-btn')
        expect(self.l('#store-code-input')).to_have_value('TEST-MEMBER')
        self.click('#store-activate-form button[type=submit]')
        expect(self.l('#store-active-bar')).to_be_visible()
        self.go('pay/result/' + self.pay_query())
        self.lookup('EC-REFUND-PRO', 'production', 'PAID', sku='store-pro')
        self.lookup('EC-REFUND-PRO', 'production', 'REFUNDED', sku='store-pro')
        expect(self.l('#status-title')).to_contain_text('已完成退款')
        expect(self.l('#copy-code-btn')).to_be_hidden()
        assert 'TEST-MEMBER' not in self.l('body').inner_text()
        stored_store = self.p.evaluate("key => JSON.parse(localStorage.getItem(key) || '[]')", STORE)
        ids = [str(item.get('orderId')) for item in stored_store]
        assert 'EC-KEEP-PRO' in ids and 'EC-REFUND-PRO' not in ids, stored_store
        member = self.p.evaluate("() => JSON.parse(localStorage.getItem('ecom_space_store_pro_v2') || 'null')")
        assert member and member.get('orderNo') == 'EC-KEEP-PRO', member
        self.p.once('dialog', lambda d: d.accept())
        self.click('#clear-history-btn')
        expect(self.l('#recent-orders-empty')).to_be_visible()
        member = self.p.evaluate("() => JSON.parse(localStorage.getItem('ecom_space_store_pro_v2') || 'null')")
        assert member and member.get('orderNo') == 'EC-KEEP-PRO', member
        self.save('regression-keep-member-cleared-history', CARD)
        self.go('store/')
        expect(self.l('#store-active-bar')).to_be_visible()
        expect(self.l('#orders-list')).to_contain_text('EC-KEEP-PRO')
        assert 'EC-REFUND-PRO' not in self.l('#orders-list').inner_text()
        self.click(BUY)
        expect(self.l('#co-total-val')).to_have_text('¥138')
        self.save('regression-keep-member-store', CHECKOUT)
        self.p.keyboard.press('Escape')

    def code_verify(self):
        # Unverified local member-code mode must never show the green check or payable ¥138.
        self.go('pay/result/' + self.pay_query(), fresh=True)
        self.lookup('EC-CV-PAID', 'production', 'PAID', sku='store-pro')
        self.lookup('EC-CV-REFUND', 'production', 'PAID', sku='store-pro', activation='TEST-REFUND')
        self.lookup('EC-CV-REFUND', 'production', 'REFUNDED', sku='store-pro', activation='TEST-REFUND')
        expect(self.l('#status-title')).to_contain_text('已完成退款')
        self.go('store/?payApi=off')
        expect(self.l('#store-active-bar')).to_be_hidden()
        self.click(BUY)
        expect(self.l('#co-prod-price')).to_have_text('¥168')
        expect(self.l('#co-total-val')).to_have_text('¥168')
        self.click('input[value=code]')
        expect(self.l('#co-inline-code-wrap')).to_be_visible()

        def unverified():
            expect(self.l('#co-prod-price')).to_have_text('常规价 ¥168')
            expect(self.l('#co-total-val')).to_have_text('¥168')
            expect(self.l('#co-total-label')).to_contain_text('验证通过后可享会员价 ¥138')
            expect(self.l('#co-warranty-line')).to_contain_text('验证通过后可享商店 Pro 下单延长质保')
            expect(self.l('#co-warranty-line')).to_contain_text('当前未验证不含')
            assert '✓' not in self.l('#co-warranty-line').inner_text()
            assert 'is-regular' in (self.l('#co-warranty-line').get_attribute('class') or '')
            expect(self.l('#co-code-unverified-note')).to_be_visible()
            expect(self.l('#co-code-unverified-note')).to_contain_text('当前按常规价 ¥168 展示')
            expect(self.l('#co-code-unverified-note')).to_contain_text('验证通过后可享会员价 ¥138 与商店 Pro 下单延长质保')
            expect(self.l('#co-code-unverified-note')).to_contain_text('未验证不可提交订单')
            expect(self.l('#co-pro-unlocked-note')).to_be_hidden()
            expect(self.l('#co-go-pay-btn')).to_be_disabled()
            expect(self.l('#co-go-pay-btn')).to_have_text('验证通过后才可提交订单')
            assert self.p.evaluate("() => localStorage.getItem('ecom_space_store_pro_v2')") is None

        def capture(name, state):
            self.save(name, CHECKOUT, state=state, total=self.l('#co-total-val').inner_text())
            card = self.l('#checkout-modal .store-modal-card')
            card.evaluate('el => { el.scrollTop = el.scrollHeight; }')
            self.p.wait_for_timeout(120)
            self.save(name + '-bottom', CHECKOUT, state=state + '-bottom',
                      total=self.l('#co-total-val').inner_text())
            card.evaluate('el => { el.scrollTop = 0; }')
            self.p.wait_for_timeout(80)

        # 1) Empty input rejected.
        self.click('#co-inline-code-btn')
        expect(self.l('#co-inline-code-err')).to_contain_text('请先输入商店 Pro 会员码')
        unverified()
        capture('code-verify-empty-rejected', 'unverified-empty')

        # The click handler must also refuse submission if the disabled attribute is bypassed.
        count = self.create_count()
        stored_before = self.p.evaluate('key => localStorage.getItem(key)', STORE)
        self.p.evaluate("""() => {
          const btn = document.getElementById('co-go-pay-btn');
          btn.disabled = false;
          btn.click();
        }""")
        expect(self.l('#checkout-step-2')).to_be_hidden()
        expect(self.l('#co-step1-error')).to_contain_text('请先完成商店 Pro 会员码验证')
        assert self.create_count() == count, self.requests
        assert self.p.evaluate('key => localStorage.getItem(key)', STORE) == stored_before
        expect(self.l('#co-go-pay-btn')).to_be_disabled()

        # 2) Invalid code rejected.
        self.p.fill('#co-inline-code-input', 'INVALID-MEMBER-CODE')
        self.click('#co-inline-code-btn')
        expect(self.l('#co-inline-code-err')).to_contain_text('本机未找到匹配的在线购买记录')
        unverified()
        capture('code-verify-invalid-rejected', 'unverified-invalid')

        # 3) Refunded order's code rejected.
        self.p.fill('#co-inline-code-input', 'TEST-REFUND')
        self.click('#co-inline-code-btn')
        expect(self.l('#co-inline-code-err')).to_contain_text('本机未找到匹配的在线购买记录')
        unverified()
        capture('code-verify-refunded-rejected', 'unverified-refunded')

        # 4) Success control restores member price, extended warranty and submission.
        self.p.fill('#co-inline-code-input', 'TEST-MEMBER')
        self.click('#co-inline-code-btn')
        expect(self.l('#co-inline-code-err')).to_be_empty()
        expect(self.l('#store-toast')).to_contain_text('会员权益已向订单服务恢复' if self.store_api else '验证成功')
        expect(self.l('#co-prod-price')).to_have_text('¥138')
        expect(self.l('#co-total-val')).to_have_text('¥138')
        expect(self.l('#co-total-label')).to_contain_text('会员专享')
        expect(self.l('#co-total-label')).to_contain_text('应付金额')
        expect(self.l('#co-warranty-line')).to_contain_text('✓ 商店 Pro 权益')
        assert 'is-regular' not in (self.l('#co-warranty-line').get_attribute('class') or '')
        expect(self.l('#co-pro-unlocked-note')).to_be_visible()
        expect(self.l('#co-pro-unlocked-note')).to_contain_text('商店 Pro 会员已生效')
        expect(self.l('#co-code-unverified-note')).to_be_hidden()
        expect(self.l('#co-pro-gate')).to_be_hidden()
        expect(self.l('#co-go-pay-btn')).to_be_enabled()
        expect(self.l('#co-go-pay-btn')).to_contain_text('¥138')
        member = self.p.evaluate("() => JSON.parse(localStorage.getItem('ecom_space_store_pro_v2') || 'null')")
        assert member and member.get('orderNo') == 'EC-CV-PAID' and member.get('verified') is True, member
        capture('code-verify-success-member', 'verified-member')
        if self.buy_online:
            self.create('chatgpt-plus', '#co-go-pay-btn')
            payload = self.requests[-1]['create']
            assert payload['skuId'] == 'chatgpt-plus' and payload['quantity'] == 1, payload
            assert payload['isStorePro'] is True, payload
        elif self.store_api:
            # 商店在线支付未开启（独立于主站支付配置）：走人工下单，仍向商店服务提交会员价凭证
            manual_before = len(self.manual_requests())
            self.click('#co-go-pay-btn')
            expect(self.l('#checkout-step-2')).to_be_visible()
            calls = self.manual_requests()
            assert len(calls) == manual_before + 1
            req = calls[-1]['store_manual']
            assert req['skuId'] == 'chatgpt-plus' and req['quantity'] == 1, req
            assert req['expectedAmount'] == 138 and req.get('memberProof'), req
            order = self.last_store_order()
            assert order['amount'] == 138 and order['memberPriced'] is True, order
            expect(self.l('#pay-order-amount')).to_have_text('¥138')
            expect(self.l('#pay-order-warranty')).to_contain_text('商店 Pro 会员权益')
            self.save('code-verify-success-order', CHECKOUT, state='verified-member-order')
        else:
            self.click('#co-go-pay-btn')
            expect(self.l('#checkout-step-2')).to_be_visible()
            expect(self.l('#pay-order-amount')).to_have_text('¥138')
            expect(self.l('#pay-order-warranty')).to_contain_text('商店 Pro 会员权益')
            self.save('code-verify-success-order', CHECKOUT, state='verified-member-order')

    def assert_manual_claim_card(self, oid, code='TEST-CLAIM'):
        expect(self.l('#status-title')).to_have_text('支付宝实付已确认，请凭订单号联系微信核对领取')
        expect(self.l('#status-message')).to_contain_text('当前未开放在线兑换')
        expect(self.l('#status-message')).to_contain_text(oid)
        expect(self.l('#status-message')).to_contain_text(CONTACT)
        expect(self.l('#fact-order-no')).to_have_text(oid)
        expect(self.l('#fact-status')).to_have_text('已付款 · 联系微信核对领取')
        expect(self.l('#code-delivery-box')).to_be_visible()
        expect(self.l('#code-delivery-kicker')).to_contain_text('返回卡密凭证')
        expect(self.l('#code-delivery-kicker')).to_contain_text('需联系微信核对领取')
        expect(self.l('#code-value-pre')).to_have_text(code)
        expect(self.l('#copy-code-btn')).to_have_text('复制返回卡密凭证')
        expect(self.l('#code-save-tip')).to_contain_text('当前未开放在线兑换')
        expect(self.l('#code-save-tip')).to_contain_text('可保存凭证')
        expect(self.l('#code-save-tip')).to_contain_text(CONTACT)
        expect(self.l('#instructions-block')).to_be_visible()
        instructions = self.l('#instructions-block').inner_text()
        for needle in (oid, CONTACT, '核对领取方式', '可保存凭证'):
            assert needle in instructions, (needle, instructions)
        expect(self.l('#act-copy-order-btn')).to_be_visible()
        expect(self.l('#act-copy-order-btn')).to_have_text('复制订单号')
        expect(self.l('#act-unlock-btn')).to_be_hidden()
        expect(self.l('#act-store-activate-btn')).to_be_hidden()
        expect(self.l('#restock-box')).to_be_hidden()
        text = self.l(CARD).inner_text()
        assert '当前未开放在线兑换' in text, text
        assert ('可保存凭证' in text or '保存为凭证' in text), text
        for forbidden in ('专属卡密已发放', '已发放卡密', '一键复制卡密', '未发放', '可直接在线解锁'):
            assert forbidden not in text, (forbidden, text)

    def wait_toast_clear(self):
        self.p.wait_for_timeout(2400)
        expect(self.l('#toast-root .toast-item')).to_have_count(0)

    def assert_manual_claim_actions(self, oid, code='TEST-CLAIM'):
        self.copied('#act-copy-order-btn', oid)
        expect(self.l('body')).to_contain_text('已复制订单号')
        expect(self.l('body')).to_contain_text(CONTACT)
        self.copied('#copy-code-btn', code)
        expect(self.l('body')).to_contain_text('已复制返回卡密凭证')
        self.copied('#status-actions [data-copy-text]', CONTACT)
        expect(self.l('body')).to_contain_text('已复制客服微信号')

    def assert_manual_claim_row(self, oid):
        row = self.l(f'.recent-order-row:has([data-select-order="{oid}"])')
        expect(row).to_be_visible()
        text = row.inner_text()
        for needle in (oid, CONTACT, '联系微信', '核对领取', '返回的卡密可保存为凭证', '已付款 · 联系微信核对领取'):
            assert needle in text, (needle, text)
        for forbidden in ('已发卡密', '已发放卡密'):
            assert forbidden not in text, (forbidden, text)
        expect(row.locator(f'[data-copy-order="{oid}"]')).to_be_visible()
        self.copied(f'.recent-order-row [data-copy-order="{oid}"]', oid)
        expect(self.l('body')).to_contain_text('已复制订单号')

    def assert_unlock_unconfigured_guidance(self):
        expect(self.l('h1')).to_contain_text('预览')
        notice = self.l('.mode-notice')
        expect(notice).to_be_visible()
        notice_text = notice.inner_text()
        for needle in ('未开放在线兑换', '无法直接在线解锁', CONTACT, '核对领取方式', '可先保存为凭证'):
            assert needle in notice_text, (needle, notice_text)
        self.p.fill('#unlock-code-input', 'TEST-CLAIM')
        self.click('#unlock-submit-btn')
        error = self.l('#unlock-error')
        expect(error).to_be_visible()
        error_text = error.inner_text()
        assert '未开放在线兑换' in error_text and CONTACT in error_text, error_text
        assert '核对领取方式' in error_text and '保存为凭证' in error_text, error_text
        assert '已发放' not in error_text and '已解锁' not in error_text, error_text
        expect(self.l('#unlocked-panel')).to_be_hidden()

    def dock_seconds(self):
        h, m, s = self.p.evaluate("""() => ['h', 'm', 's'].map(unit => parseInt(
          document.querySelector('[data-dock-top] [data-promo-unit="' + unit + '"]').textContent, 10))""")
        return h * 3600 + m * 60 + s

    def copy_fix(self):
        # F1: membership PAID without online redeem keeps returned code as a savable
        # credential and tells the buyer to contact WeChat with the order number.
        if self.payment_api and not self.unlock_api:
            self.go('pay/result/', fresh=True)
            summary = self.l('#channel-summary').inner_text()
            assert CONTACT in summary and '核对领取方式' in summary, summary
            self.lookup('EC-PAYONLY-MEMBER', 'production', 'PAID')
            self.assert_manual_claim_card('EC-PAYONLY-MEMBER')
            self.assert_manual_claim_actions('EC-PAYONLY-MEMBER')
            self.assert_manual_claim_row('EC-PAYONLY-MEMBER')
            self.wait_toast_clear()
            self.l(CARD).scroll_into_view_if_needed()
            self.save('paid-unlock-unconfigured', CARD)
            self.save('paid-unlock-unconfigured-history-list', '.history-section')

            self.go('pay/result/')
            self.assert_manual_claim_row('EC-PAYONLY-MEMBER')
            self.click('[data-select-order="EC-PAYONLY-MEMBER"]')
            expect(self.l('#fact-order-no')).to_have_text('EC-PAYONLY-MEMBER')
            self.assert_manual_claim_card('EC-PAYONLY-MEMBER')
            self.assert_manual_claim_actions('EC-PAYONLY-MEMBER')
            self.wait_toast_clear()
            self.l(CARD).scroll_into_view_if_needed()
            self.save('paid-unlock-unconfigured-history-selected', CARD)

            # Independent store entitlement keeps its own activation path.
            self.lookup('EC-PAYONLY-STORE', 'production', 'PAID', sku='store-pro')
            expect(self.l('#status-title')).to_have_text('支付宝实付已确认，专属卡密已发放')
            expect(self.l('#fact-status')).to_have_text('已发放卡密')
            expect(self.l('#code-delivery-kicker')).to_contain_text('专属卡密')
            expect(self.l('#code-value-pre')).to_have_text('TEST-MEMBER')
            expect(self.l('#copy-code-btn')).to_have_text('一键复制卡密')
            expect(self.l('#act-store-activate-btn')).to_be_visible()
            assert self.l('#act-store-activate-btn').get_attribute('href') == self.base + 'store/?activateCode=TEST-MEMBER'
            expect(self.l('#act-unlock-btn')).to_be_hidden()
            expect(self.l('#act-copy-order-btn')).to_be_hidden()
            self.copied('#copy-code-btn', 'TEST-MEMBER')
            expect(self.l('body')).to_contain_text('已复制专属激活卡密')
            store_row = self.l('.recent-order-row:has([data-select-order="EC-PAYONLY-STORE"])')
            store_text = store_row.inner_text()
            assert '已发卡密' in store_text and '联系微信' not in store_text, store_text
            assert not store_row.locator('[data-copy-order]').count()
            self.wait_toast_clear()
            self.l(CARD).scroll_into_view_if_needed()
            self.save('store-independent-paid', CARD)

            # Test order stays labeled as a non-charged sandbox receipt.
            self.lookup('EC-PAYONLY-SANDBOX', 'sandbox', 'PAID')
            expect(self.l('#status-title')).to_have_text('测试订单，未实际扣款')
            expect(self.l('#copy-code-btn')).to_have_text('复制测试回执')
            expect(self.l('#act-copy-order-btn')).to_be_hidden()
            expect(self.l('#act-unlock-btn')).to_be_hidden()
            assert '返回卡密凭证' not in self.l(CARD).inner_text()
            self.copied('#copy-code-btn', 'TEST-CLAIM')
            expect(self.l('body')).to_contain_text('已复制测试回执')
            self.wait_toast_clear()
            self.l(CARD).scroll_into_view_if_needed()
            self.save('test-order-unaffected', CARD)

            # Pending restock keeps its voucher/restock branch.
            self.lookup('EC-PAYONLY-RESTOCK', 'production', 'PAID_WAIT_RESTOCK')
            expect(self.l('#status-title')).to_contain_text('等待补发')
            expect(self.l('#fact-status')).to_have_text('待补发')
            expect(self.l('#restock-box')).to_be_visible()
            expect(self.l('#code-delivery-box')).to_be_hidden()
            expect(self.l('#act-copy-order-btn')).to_be_hidden()
            expect(self.l('#act-unlock-btn')).to_be_hidden()
            assert '返回卡密凭证' not in self.l(CARD).inner_text()
            self.l(CARD).scroll_into_view_if_needed()
            self.save('restock-unaffected', CARD)

            self.go('unlock/', fresh=True)
            self.assert_unlock_unconfigured_guidance()
            self.save('unlock-unconfigured-guidance', '.unlock-page')
        elif self.unlock_api:
            # F1 control: configured online redeem keeps direct code delivery and unlock.
            self.go('pay/result/', fresh=True)
            expect(self.l('#channel-summary')).to_contain_text('在线订单核验到账后可查看卡密或补发进度。')
            self.lookup('EC-DUAL-MEMBER', 'production', 'PAID')
            expect(self.l('#status-title')).to_have_text('支付宝实付已确认，专属卡密已发放')
            expect(self.l('#status-message')).to_contain_text('请及时复制并妥善保存下方卡密。')
            expect(self.l('#fact-status')).to_have_text('已发放卡密')
            expect(self.l('#code-delivery-kicker')).to_have_text('ACTIVATION KEY · 专属卡密 / 激活码')
            expect(self.l('#code-value-pre')).to_have_text('TEST-CLAIM')
            expect(self.l('#copy-code-btn')).to_have_text('一键复制卡密')
            expect(self.l('#act-unlock-btn')).to_be_visible()
            assert self.l('#act-unlock-btn').get_attribute('href') == self.base + 'unlock/?code=TEST-CLAIM'
            expect(self.l('#act-copy-order-btn')).to_be_hidden()
            self.copied('#copy-code-btn', 'TEST-CLAIM')
            expect(self.l('body')).to_contain_text('已复制专属激活卡密')
            row = self.l('.recent-order-row:has([data-select-order="EC-DUAL-MEMBER"])')
            row_text = row.inner_text()
            assert '已发卡密' in row_text and '联系微信' not in row_text, row_text
            assert not row.locator('[data-copy-order]').count()
            self.wait_toast_clear()
            self.l(CARD).scroll_into_view_if_needed()
            self.save('dual-online-delivery-retained', CARD)
            self.save('dual-online-history-list', '.history-section')

            self.click('#act-unlock-btn')
            self.p.wait_for_url(lambda url: 'unlock/?code=TEST-CLAIM' in url)
            expect(self.l('#unlock-code-input')).to_have_value('TEST-CLAIM')
            self.click('#unlock-submit-btn')
            expect(self.l('#downloads-list a')).to_be_visible()
            self.wait_toast_clear()
            self.l('#unlocked-panel').scroll_into_view_if_needed()
            self.save('dual-online-unlock-claimed', '#unlocked-panel')

            self.go('pay/result/')
            dual_row = self.l('.recent-order-row:has([data-select-order="EC-DUAL-MEMBER"])')
            expect(dual_row).to_be_visible()
            dual_text = dual_row.inner_text()
            assert '已发卡密' in dual_text and '联系微信' not in dual_text, dual_text
            self.click('[data-select-order="EC-DUAL-MEMBER"]')
            expect(self.l('#fact-order-no')).to_have_text('EC-DUAL-MEMBER')
            expect(self.l('#status-title')).to_have_text('支付宝实付已确认，专属卡密已发放')
            expect(self.l('#act-unlock-btn')).to_be_visible()
            expect(self.l('#act-copy-order-btn')).to_be_hidden()
            self.l(CARD).scroll_into_view_if_needed()
            self.save('dual-online-history-retained', CARD)
        else:
            # F1 offline/unconfigured history echo from a previously verified local order.
            record = dict(
                orderNo='EC-OFFLINE-MEMBER', queryToken=TOKEN, skuId='pro-lifetime',
                skuTitle='工具与资料会员永久买断', bizType='membership', quantity=1,
                amount='99.00', status='PAID', mode='production', paidAt='2026-01-01T10:00:00Z',
                activationCode='TEST-CLAIM', instructions='测试数据中的发卡说明',
                createdAt='2026-01-01T10:00:00Z', updatedAt='2026-01-01T10:00:00Z')
            self.go('pay/result/', fresh=True)
            self.p.evaluate('([key, value]) => localStorage.setItem(key, JSON.stringify([value]))',
                            [PAY_ORDERS_KEY, record])
            self.p.reload()
            expect(self.l('body')).to_be_visible()
            self.assert_manual_claim_row('EC-OFFLINE-MEMBER')
            self.save('offline-history-list', '.history-section')
            self.click('[data-select-order="EC-OFFLINE-MEMBER"]')
            expect(self.l('#fact-order-no')).to_have_text('EC-OFFLINE-MEMBER')
            self.assert_manual_claim_card('EC-OFFLINE-MEMBER')
            self.assert_manual_claim_actions('EC-OFFLINE-MEMBER')
            self.wait_toast_clear()
            self.l(CARD).scroll_into_view_if_needed()
            self.save('offline-history-echo', CARD)
            self.go('unlock/', fresh=True)
            self.assert_unlock_unconfigured_guidance()
            self.save('unlock-unconfigured-guidance', '.unlock-page')

        # F2: early-bird expiry/crossing updates visible nodes and auxiliary
        # aria-label/title together; the normal countdown keeps ticking.
        self.go('', fresh=True)
        self.p.evaluate('key => localStorage.setItem(key, String(Date.now() - 5000))', PROMO_KEY)
        self.p.reload()
        expect(self.l('.top-strip')).to_contain_text('¥99')
        expect(self.l('[data-dock-top]')).to_be_visible()
        self.assert_promo_active_attrs()
        before = self.dock_seconds()
        assert 86380 <= before <= 86399, before
        self.save('countdown-normal-active', '.top-strip')
        self.p.wait_for_timeout(1300)
        after = self.dock_seconds()
        assert 1 <= before - after <= 4, (before, after)
        expect(self.l('.top-strip')).to_contain_text('¥99')
        self.assert_promo_active_attrs()

        self.go('', fresh=True)
        deadline = self.p.evaluate("""key => {
          const deadline = Date.now() + 3600;
          localStorage.setItem(key, String(deadline - 86400000));
          return deadline;
        }""", PROMO_KEY)
        self.p.wait_for_function(
            "() => document.querySelector('.top-strip')?.innerText.includes('¥99')", timeout=2500)
        expect(self.l('[data-dock-top]')).to_be_visible()
        self.assert_promo_active_attrs()
        self.click('.top-strip-cta')
        expect(self.l(MODAL)).to_be_visible()
        expect(self.l('#pro-modal-context')).to_contain_text('¥99')
        expect(self.l('#pro-lock-bar [data-promo-live]')).to_be_visible()
        expect(self.l('#pro-lock-expired')).to_be_hidden()
        self.assert_promo_active_attrs()
        self.save('crossing-active-modal', MODAL)
        self.p.wait_for_function(
            "() => document.querySelector('#pro-eb-plan-price')?.textContent.trim() === '¥299'", timeout=7000)
        observed = self.p.evaluate('() => Date.now()')
        assert -150 <= observed - deadline < 650, observed - deadline
        expect(self.l('#pro-modal-context')).to_contain_text('永久买断 ¥299')
        assert '¥99' not in self.l('#pro-modal-context').inner_text()
        expect(self.l('#pro-lock-bar [data-promo-live]')).to_be_hidden()
        expect(self.l('#pro-lock-expired')).to_be_visible()
        self.assert_promo_expired_attrs()
        self.save('crossing-expired-modal', MODAL)
        self.p.keyboard.press('Escape')
        expect(self.l(MODAL)).to_be_hidden()
        expect(self.l('.top-strip')).not_to_contain_text('¥99', use_inner_text=True)
        expect(self.l('.top-strip-cta')).to_contain_text('永久买断 ¥299')
        self.p.locator('.promo-price-grid').scroll_into_view_if_needed()
        expect(self.l('.price-cta-clay')).to_contain_text('¥299')
        assert '¥99' not in self.l('#pricing').inner_text()
        self.assert_promo_expired_attrs()
        self.save('crossing-expired-pricing', '#pricing')

        self.p.reload()
        expect(self.l('body')).to_be_visible()
        expect(self.l('.top-strip-cta')).to_contain_text('永久买断 ¥299')
        expect(self.l('.top-strip')).not_to_contain_text('¥99', use_inner_text=True)
        self.assert_promo_expired_attrs()
        assert '¥99' not in self.l('body').inner_text()
        self.p.locator('.promo-price-grid').scroll_into_view_if_needed()
        expect(self.l('.price-cta-clay')).to_contain_text('¥299')
        self.assert_promo_expired_attrs()
        self.save('expired-refresh-pricing', '#pricing')
        self.click('.top-strip-cta')
        expect(self.l(MODAL)).to_be_visible()
        expect(self.l('#pro-modal-context')).to_contain_text('永久买断 ¥299')
        assert '¥99' not in self.l('#pro-modal-context').inner_text()
        expect(self.l('#pro-eb-plan-price')).to_have_text('¥299')
        expect(self.l('#pro-lock-bar [data-promo-live]')).to_be_hidden()
        expect(self.l('#pro-lock-expired')).to_be_visible()
        self.assert_promo_expired_attrs()
        self.save('expired-refresh-modal', MODAL)

    def first_paint_log(self):
        data = self.p.evaluate("""() => ({
          frames: window.__firstPaintFrames || 0,
          log: window.__firstPaintLog || [],
        })""")
        assert data['frames'] >= 2, data
        return [{key: value for key, value in entry.items() if key != 'signature'}
                for entry in data['log']]

    @staticmethod
    def compact_frames(log):
        return [dict(ms=frame['ms'], cta=frame['cta'], attrs=frame['attrs'],
                     live=frame['live'], badge=frame['badge']) for frame in log]

    @staticmethod
    def frame_kind(frame):
        cta = frame['cta']
        if cta == NEUTRAL_CTA:
            return 'neutral'
        if '¥299' in cta:
            return 'expired'
        if '¥99' in cta:
            return 'active' if frame['live'] and frame['badge'] else 'pending'
        raise AssertionError(('unexpected first-paint CTA', frame))

    def assert_first_paint_frame(self, frame):
        kind = self.frame_kind(frame)
        attrs = frame['attrs']
        compact = re.sub(r'\s+', '', frame['strip'])
        if kind == 'neutral':
            assert NEUTRAL_STRIP in frame['strip'], frame
            for forbidden in ('¥99', '早鸟', '立即锁', '倒计时', '剩余时间'):
                assert forbidden not in frame['strip'], (forbidden, frame)
            assert attrs == [], frame
            assert not frame['live'] and not frame['badge'], frame
        elif kind == 'pending':
            assert '¥99' in frame['strip'] and '早鸟' in frame['strip'], frame
            assert '¥299' not in frame['strip'], frame
            assert not frame['live'] and not frame['badge'], frame
            assert re.search(r'\d+时', compact) is None, frame
            assert 'aria-label=早鸟限时倒计时' in attrs, frame
            assert 'title=早鸟限时倒计时 · 查看当前会员价格' in attrs, frame
        elif kind == 'active':
            assert '¥99' in frame['strip'] and '¥299' not in frame['strip'], frame
            assert frame['live'] and frame['badge'], frame
            assert re.search(r'\d+时', compact) is not None, frame
            assert 'aria-label=早鸟限时倒计时' in attrs, frame
            assert 'title=早鸟限时倒计时 · 查看当前会员价格' in attrs, frame
            assert 'aria-label=早鸟剩余时间' in attrs, frame
            assert 'aria-label=早鸟限时剩余时间' in attrs, frame
            assert 'title=查看 24 小时早鸟买断说明' in attrs, frame
        elif kind == 'expired':
            assert '¥99' not in frame['strip'] and '¥99' not in frame['cta'], frame
            assert '¥299' in frame['strip'], frame
            assert attrs == [], frame
            assert not frame['live'] and not frame['badge'], frame
        return kind

    def assert_delayed_neutral(self, case):
        assert self.held_base_routes, 'BaseLayout script should still be held'
        cta = self.l('.top-strip-cta')
        expect(cta).to_be_visible()
        cta_text = cta.inner_text().strip()
        strip_text = self.l('.top-strip').inner_text().strip()
        body_text = self.l('body').inner_text()
        assert cta_text == NEUTRAL_CTA, (case, cta_text)
        assert NEUTRAL_STRIP in strip_text, (case, strip_text)
        for forbidden in ('¥99', '早鸟', '立即锁', '倒计时', '剩余时间'):
            assert forbidden not in strip_text, (case, forbidden, strip_text)
        for forbidden in ('¥99', '早鸟', '立即锁'):
            assert forbidden not in body_text, (case, forbidden, body_text[:500])
        attrs = self.promo_aux_attrs()
        assert attrs == [], (case, attrs)
        assert cta.get_attribute('data-open-pro-modal') is None, case
        assert cta.evaluate('el => el.tagName') == 'A', case
        assert cta.get_attribute('href') == self.base + '#pricing', (case, cta.get_attribute('href'))
        overflow = self.p.evaluate('document.documentElement.scrollWidth - innerWidth')
        assert overflow <= 1, (case, overflow)
        box = cta.bounding_box()
        assert box and box['width'] > 0 and box['height'] > 0, (case, box)

    def assert_delayed_nav(self, case):
        if self.device == 'desktop':
            links = self.l('.nav-desktop a[data-nav-key]')
            expect(links).to_have_count(5)
            for index in range(5):
                link = links.nth(index)
                expect(link).to_be_visible()
                href = link.get_attribute('href')
                assert href and href.startswith(self.base), (case, href)
        else:
            button = self.l('#mobile-menu-btn')
            expect(button).to_be_visible()
            expect(self.l('#mobile-nav')).to_be_hidden()
            button.click()
            expect(self.l('#mobile-nav')).to_be_visible()
            links = self.l('#mobile-nav a[data-nav-key]')
            expect(links).to_have_count(5)
            for index in range(5):
                link = links.nth(index)
                expect(link).to_be_visible()
                href = link.get_attribute('href')
                assert href and href.startswith(self.base), (case, href)
            button.click()
            expect(self.l('#mobile-nav')).to_be_hidden()
        brand = self.l('a.brand')
        expect(brand).to_be_visible()
        assert brand.get_attribute('href') == self.base, (case, brand.get_attribute('href'))

    def delayed_prelude(self, case, storage, deadline=None):
        if storage is None:
            self.p.evaluate('key => localStorage.removeItem(key)', PROMO_KEY)
        else:
            self.p.evaluate('([key, value]) => localStorage.setItem(key, String(value))',
                            [PROMO_KEY, storage])
        self.hold_base_layout = True
        self.held_base_routes.clear()
        self.p.reload(wait_until='commit')
        try:
            expect(self.l('.top-strip-cta')).to_be_visible()
            self.wait_held_base_layout()
            if deadline is None:
                self.p.wait_for_timeout(750)
            else:
                started = time.monotonic()
                while True:
                    now = self.p.evaluate('() => Date.now()')
                    if (time.monotonic() - started) * 1000 >= 750 and now >= deadline:
                        break
                    self.p.wait_for_timeout(30)
            held_at = self.p.evaluate('() => Date.now()')
            assert self.held_base_routes, 'BaseLayout script released before delayed checks'
            self.assert_delayed_neutral(case)
            self.assert_delayed_nav(case)
            shot = self.cdp_screenshot(f'firstpaint-{case}-750ms')
            self.records.append(dict(
                case=f'firstpaint-{case}-750ms', stage='delayed-750ms',
                cta=self.l('.top-strip-cta').inner_text().strip(),
                strip=self.l('.top-strip').inner_text().strip(),
                auxAttrs=self.promo_aux_attrs(), heldAt=held_at, deadline=deadline,
                screenshot=shot,
            ))
            return shot
        except Exception:
            if self.held_base_routes:
                self.release_held_base_layout()
            raise

    def first_paint(self):
        self.ctx.add_init_script(FIRST_PAINT_SAMPLER)
        self.go('', fresh=True)

        # 1) Blank first visit: normal refresh keeps neutral/valid pending without expired flash.
        self.p.evaluate('key => localStorage.removeItem(key)', PROMO_KEY)
        self.p.reload(wait_until='commit')
        expect(self.l('.top-strip-cta')).to_contain_text('立即锁 ¥99')
        self.p.wait_for_function(
            "() => document.querySelector('.top-strip-cta')?.hasAttribute('data-open-pro-modal')"
        )
        self.p.wait_for_timeout(120)
        log = self.first_paint_log()
        kinds = [self.assert_first_paint_frame(frame) for frame in log]
        assert 'pending' in kinds, log
        assert 'expired' not in kinds and 'active' not in kinds, log
        expect(self.l('[data-dock-top]')).to_be_hidden()
        expect(self.l('[data-dock-header]')).to_be_hidden()
        expect(self.l('#promo-fly-popup')).to_be_hidden()
        assert self.l('.top-strip-cta').inner_text().strip() == '立即锁 ¥99 →'
        self.assert_promo_active_attrs()
        self.save('firstpaint-blank-refresh', '.top-strip', frameStates=self.compact_frames(log))

        # 2) Valid active session: normal refresh shows active countdown and keeps ticking.
        self.p.evaluate('key => localStorage.setItem(key, String(Date.now() - 5000))', PROMO_KEY)
        self.p.reload(wait_until='commit')
        expect(self.l('.top-strip-cta')).to_contain_text('立即锁 ¥99')
        expect(self.l('[data-dock-top]')).to_be_visible()
        expect(self.l('[data-dock-header]')).to_be_visible()
        self.assert_promo_active_attrs()
        before = self.dock_seconds()
        assert 86380 <= before <= 86399, before
        self.p.wait_for_timeout(1300)
        after = self.dock_seconds()
        assert 1 <= before - after <= 4, (before, after)
        log = self.first_paint_log()
        kinds = [self.assert_first_paint_frame(frame) for frame in log]
        assert 'active' in kinds, log
        assert 'expired' not in kinds and 'pending' not in kinds, log
        self.save('firstpaint-active-refresh', '.top-strip', frameStates=self.compact_frames(log))

        # 3) Expired session: normal refresh never exposes ¥99/early-bird on any sampled frame.
        self.p.evaluate('key => localStorage.setItem(key, String(Date.now() - 86500000))', PROMO_KEY)
        self.p.reload(wait_until='commit')
        expect(self.l('.top-strip-cta')).to_contain_text('永久买断 ¥299')
        self.assert_promo_expired_attrs()
        self.p.wait_for_timeout(150)
        log = self.first_paint_log()
        kinds = [self.assert_first_paint_frame(frame) for frame in log]
        assert 'expired' in kinds, log
        assert all(kind in ('neutral', 'expired') for kind in kinds), log
        assert '¥99' not in self.l('body').inner_text()
        self.save('firstpaint-expired-refresh', '.top-strip', frameStates=self.compact_frames(log))

        # 4) Live crossing: normal refresh starts active then switches to ¥299 without reversion.
        deadline = self.p.evaluate("""key => {
          const deadline = Date.now() + 3000;
          localStorage.setItem(key, String(deadline - 86400000));
          return deadline;
        }""", PROMO_KEY)
        self.p.reload(wait_until='commit')
        expect(self.l('.top-strip-cta')).to_contain_text('立即锁 ¥99')
        expect(self.l('[data-dock-top]')).to_be_visible()
        self.assert_promo_active_attrs()
        self.cdp_screenshot('firstpaint-cross-refresh-active')
        expect(self.l('.top-strip-cta')).to_contain_text('永久买断 ¥299', timeout=6500)
        self.p.wait_for_timeout(130)
        observed = self.p.evaluate('() => Date.now()')
        assert observed >= deadline, (observed, deadline)
        log = self.first_paint_log()
        kinds = [self.assert_first_paint_frame(frame) for frame in log]
        assert 'active' in kinds and 'expired' in kinds, log
        assert 'pending' not in kinds, log
        first_expired = kinds.index('expired')
        assert all(kind == 'expired' for kind in kinds[first_expired:]), kinds
        assert all(kind in ('neutral', 'active') for kind in kinds[:first_expired]), kinds
        self.assert_promo_expired_attrs()
        assert '¥99' not in self.l('body').inner_text()
        self.save('firstpaint-cross-refresh-expired', '.top-strip',
                  frameStates=self.compact_frames(log), deadline=deadline, observed=observed)

        # 5) BaseLayout module held 750ms: neutral actual screen/attrs for all four states.
        self.delayed_prelude('delay-blank', None)
        self.release_held_base_layout()
        expect(self.l('.top-strip-cta')).to_contain_text('立即锁 ¥99')
        expect(self.l('.top-strip-cta')).to_have_attribute('data-open-pro-modal', 'early-bird')
        expect(self.l('[data-dock-top]')).to_be_hidden()
        expect(self.l('[data-dock-header]')).to_be_hidden()
        expect(self.l('#promo-fly-popup')).to_be_hidden()
        self.assert_promo_active_attrs()
        self.save('firstpaint-delay-blank-settled', '.top-strip')

        self.delayed_prelude('delay-valid', int(time.time() * 1000) - 5000)
        self.release_held_base_layout()
        expect(self.l('.top-strip-cta')).to_contain_text('立即锁 ¥99')
        expect(self.l('[data-dock-top]')).to_be_visible()
        expect(self.l('[data-dock-header]')).to_be_visible()
        expect(self.l('.top-strip')).to_contain_text('¥99')
        expect(self.l('.top-strip')).not_to_contain_text('¥299', use_inner_text=True)
        self.assert_promo_active_attrs()
        self.save('firstpaint-delay-valid-settled', '.top-strip')

        self.delayed_prelude('delay-expired', int(time.time() * 1000) - 86500000)
        self.release_held_base_layout()
        expect(self.l('.top-strip-cta')).to_contain_text('永久买断 ¥299')
        expect(self.l('.top-strip')).not_to_contain_text('¥99', use_inner_text=True)
        self.assert_promo_expired_attrs()
        assert '¥99' not in self.l('body').inner_text()
        self.save('firstpaint-delay-expired-settled', '.top-strip')

        deadline = self.p.evaluate("""key => {
          const deadline = Date.now() + 900;
          localStorage.setItem(key, String(deadline - 86400000));
          return deadline;
        }""", PROMO_KEY)
        self.delayed_prelude('delay-cross', deadline - 86400000, deadline=deadline)
        held_at = self.records[-1]['heldAt']
        assert held_at >= deadline, (held_at, deadline)
        self.release_held_base_layout()
        expect(self.l('.top-strip-cta')).to_contain_text('永久买断 ¥299')
        expect(self.l('.top-strip')).not_to_contain_text('¥99', use_inner_text=True)
        self.assert_promo_expired_attrs()
        assert '¥99' not in self.l('body').inner_text()
        log = self.first_paint_log()
        kinds = [self.assert_first_paint_frame(frame) for frame in log]
        assert 'expired' in kinds, log
        assert all(kind in ('neutral', 'expired') for kind in kinds), log
        assert 'active' not in kinds and 'pending' not in kinds, log
        self.save('firstpaint-delay-cross-settled', '.top-strip',
                  frameStates=self.compact_frames(log), deadline=deadline, heldAt=held_at)
        self.p.evaluate('key => localStorage.removeItem(key)', PROMO_KEY)

        # 6) Scripts fully disabled: neutral first paint, usable top-strip/header
        # navigation and contained layout without relying on any script.
        mobile = self.device == 'mobile'
        width, height = DEVICES[self.device]
        nojs = self.browser.new_context(
            viewport=dict(width=width, height=height), has_touch=mobile, is_mobile=mobile,
            device_scale_factor=2 if mobile else 1, service_workers='block',
            java_script_enabled=False, locale='zh-CN')
        nojs.route('**/*', self.serve_nojs)
        page = nojs.new_page()
        page.set_default_timeout(4500)
        try:
            page.goto(self.root)
            cta = page.locator('.top-strip-cta')
            expect(cta).to_be_visible()
            assert cta.inner_text().strip() == NEUTRAL_CTA
            assert cta.get_attribute('href') == self.base + '#pricing'
            body_text = page.locator('body').inner_text()
            for forbidden in ('¥99', '早鸟', '立即锁'):
                assert forbidden not in body_text, (forbidden, body_text[:500])
            stale_attrs = page.locator(
                '[aria-label*="早鸟"], [aria-label*="倒计时"], [aria-label*="剩余时间"], '
                '[title*="早鸟"], [title*="倒计时"], [title*="剩余时间"]')
            assert stale_attrs.count() == 0, stale_attrs.count()
            strip_box = page.locator('.top-strip').bounding_box()
            cta_box = cta.bounding_box()
            assert strip_box and cta_box, (strip_box, cta_box)
            assert strip_box['x'] >= -1 and strip_box['x'] + strip_box['width'] <= width + 1, strip_box
            assert cta_box['x'] >= -1 and cta_box['x'] + cta_box['width'] <= width + 1, cta_box
            if self.device == 'desktop':
                links = page.locator('.nav-desktop a[data-nav-key]')
                expect(links).to_have_count(5)
                for index in range(5):
                    expect(links.nth(index)).to_be_visible()
            else:
                expect(page.locator('#mobile-menu-btn')).to_be_visible()
            expect(page.locator('a.brand')).to_be_visible()
            nojs_shot = None
            if self.args.output:
                file = self.args.output / f'{self.device}-firstpaint-nojs-neutral.png'
                page.screenshot(path=file)
                nojs_shot = file.name
            cta.click()
            page.wait_for_url(self.root + '#pricing')
            pricing_box = None
            previous_y = None
            stable = 0
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline:
                pricing_box = page.locator('#pricing').bounding_box()
                if (pricing_box and pricing_box['y'] < height
                        and pricing_box['y'] + pricing_box['height'] > 0):
                    if previous_y is not None and abs(pricing_box['y'] - previous_y) < 1:
                        stable += 1
                        if stable >= 2:
                            break
                    else:
                        stable = 0
                    previous_y = pricing_box['y']
                else:
                    previous_y = None
                    stable = 0
                time.sleep(0.06)
            assert pricing_box and 0 <= pricing_box['y'] < height and pricing_box['y'] + pricing_box['height'] > 0, pricing_box
            print(self.device, 'firstpaint-nojs', flush=True)
            item = dict(case='firstpaint-nojs', cta=NEUTRAL_CTA, href=self.base + '#pricing',
                        pricedInViewport=True, nojsScreenshot=nojs_shot)
            if self.args.output:
                file = self.args.output / f'{self.device}-firstpaint-nojs-pricing.png'
                page.screenshot(path=file)
                item['screenshot'] = file.name
            self.records.append(item)
        finally:
            nojs.close()

    def run(self):
        for test in self.args.sections:
            getattr(self, test)()
        assert not self.errors, self.errors
        if self.args.output:
            result = dict(device=self.device, base=self.base, online=self.args.online,
                          paymentApi=self.payment_api, unlockApi=self.unlock_api,
                          requests=self.requests, records=self.records, pageErrors=self.errors)
            file = self.args.output / (self.device + '.json')
            file.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
        self.ctx.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--channel', default='msedge')
    parser.add_argument('--dist', type=Path, default=Path('dist'))
    parser.add_argument('--base', default='/')
    parser.add_argument('--online', action='store_true', help='payment + unlock API fixture build')
    parser.add_argument('--payment-only', action='store_true', help='payment API configured, unlock API absent')
    parser.add_argument('--store-api', action='store_true', help='store API fixture build (manual/lookup/member)')
    parser.add_argument('--store-online', action='store_true', help='store online enabled fixture build (store API + payment API + online flag)')
    parser.add_argument('--store-online-skus', default='', help='comma-separated PUBLIC_STORE_ONLINE_SKUS allowlist (defaults to store-pro when --store-online is set)')
    parser.add_argument('--no-main-payment', action='store_true', help='online store build without main PUBLIC_PAYMENT_API_BASE')
    parser.add_argument('--store-api-prefix', default='', help='path prefix of PUBLIC_STORE_API_BASE for isolation assertions')
    parser.add_argument('--payment-api-prefix', default='', help='path prefix of PUBLIC_PAYMENT_API_BASE for isolation assertions')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--sections', nargs='+', default=['prices','delivery','payments','store','content','regressions','code_verify','copy_fix','first_paint'])
    args = parser.parse_args()
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=args.channel)
        for device in DEVICES:
            Journey(browser, device, args).run()
        browser.close()
    print('PASS', args.sections)
