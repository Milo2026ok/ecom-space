"""Local regression suite. Requires Python 3.10+, Playwright and Edge (or --channel chromium).
After npm run build, run npm run test:journeys. For the online fixture build, set
both PUBLIC_PAYMENT_API_BASE and PUBLIC_UNLOCK_API_BASE to http://127.0.0.1
and pass --online. All HTTP responses come from dist or fixtures, including redirects.
"""
import argparse
import json
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

HOST = 'http://127.0.0.1'
CONTACT = 'zhangfacai_ecom'
TOKEN = 'TEST' * 12
PROMO_KEY = 'ecom_space_eb24_start'
STORE = 'ecom_space_store_orders_v2'
PRICES = {'pro-lifetime': 99, 'pro-annual': 199, 'pro-lifetime-regular': 299, 'store-pro': 29}
DEVICES = {'desktop': (1440, 900), 'mobile': (390, 844)}
MODAL = '#pro-unlock-modal'
CARD = '#pay-status-card'
CHECKOUT = '#checkout-modal'
BUY = '[data-buy-product=chatgpt-plus]'
GATE = '[data-open-pro-activate=activate]'
PLAN = '[data-pro-plan=early-bird]'
YEAR = '[data-pro-plan=yearly]'


class Journey:
    def __init__(self, browser, device, args):
        self.args, self.device = args, device
        self.base = '/' + args.base.strip('/') + '/' if args.base.strip('/') else '/'
        self.root = HOST + self.base
        self.errors, self.records, self.requests = [], [], []
        self.responses = {}
        self.wrong_amount = False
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
        if u.netloc != '127.0.0.1':
            return route.abort()
        if u.path == '/api/orders/status':
            oid = parse_qs(u.query)['orderNo'][0]
            status, data = self.responses[oid]
            self.requests.append(dict(lookup=oid, http=status, response=data))
            return route.fulfill(status=status, json=data)
        if u.path == '/api/redeem':
            assert req.post_data_json == {'code': 'TEST-CLAIM'}
            self.requests.append(dict(redeem='TEST-CLAIM'))
            return route.fulfill(json=dict(ok=True, maskedCode='TEST-****', planLabel='本地验证样例',
                                           downloads=[dict(title='测试文件', downloadUrl=HOST + '/sample.zip')]))
        if u.path == '/api/orders/create':
            body = req.post_data_json
            sku = body['skuId']
            self.requests.append(dict(create=body))
            assert 'amount' not in body and 'price' not in body
            assert body['returnUrl'].startswith(self.root + 'pay/result/'), body
            qty = body.get('quantity', 1) or 1
            amount = (PRICES[sku] if sku in PRICES else (138 if body['isStorePro'] else 168)) * qty
            return route.fulfill(json=dict(**body, ok=True, amount=str(1 if self.wrong_amount else amount),
                                           skuTitle='本地样例', queryToken=TOKEN, orderNo='LOCAL-' + sku,
                                           mode='sandbox', status='PENDING', payRedirectUrl=HOST + '/fixture/' + sku))
        if u.path.startswith('/fixture/'):
            return route.fulfill(content_type='text/plain', body='Local redirect stub')
        path = self.args.dist / u.path.removeprefix(self.base).lstrip('/')
        if path.is_dir():
            path = path / 'index.html'
        if path.is_file() and path.resolve().is_relative_to(self.args.dist.resolve()):
            return route.fulfill(path=path)
        if req.resource_type in ('document', 'script', 'fetch', 'stylesheet'):
            self.errors.append('Unexpected request ' + u.path)
        return route.abort()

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

    def prices(self):
        self.go()
        expect(self.l('.top-strip')).to_contain_text('¥99')
        self.p.locator('#pricing').scroll_into_view_if_needed()
        expect(self.l('#promo-fly-popup')).to_be_visible()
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
        if self.args.online:
            self.create('pro-lifetime')
            self.go()
            self.click('.top-strip-cta')
        # Cross 24h with the modal still open. No reload or event dispatch.
        self.expire()
        expect(self.l('.pro-note-box')).to_be_hidden()
        assert self.l('#pro-copy-note-btn').get_attribute('data-copy-text') is None
        assert '¥99' not in self.l(MODAL).inner_text()
        expect(self.l('#pro-modal-context')).to_contain_text('永久买断 ¥299')
        expect(self.l(MODAL)).to_contain_text('核价')
        expect(self.l('#toast-root')).to_be_empty()
        self.save('cross-24h', MODAL)
        self.click(YEAR)
        self.copied('#pro-copy-note-btn', '电商策库年度199')
        if self.args.online:
            self.create('pro-annual')
            self.go()
            self.click('.top-strip-cta')
        self.click(PLAN)
        expect(self.l('#pro-copy-note-btn')).to_be_hidden()
        self.p.keyboard.press('Escape')
        self.p.reload()
        expect(self.l('.price-cta-clay')).to_contain_text('¥299')
        assert '¥99' not in self.l('body').inner_text()
        assert '¥99' not in self.l('#faq').text_content()
        expect(self.l('#faq')).to_contain_text('永久买断 ¥299')
        self.l('.promo-price-grid').scroll_into_view_if_needed()
        self.save('expired-pricing', '#pricing')
        self.click('.price-cta-clay')
        if self.args.online:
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
        action = '#pro-alipay-submit-btn' if self.args.online else '#pro-copy-note-btn'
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

    def delivery(self):
        self.go('unlock/', fresh=True)
        if self.args.online:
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
        expect(self.l('#modal-redeem-feedback')).to_contain_text('验证通过' if self.args.online else CONTACT)
        self.save('modal-claim', MODAL)
        if not self.args.online:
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
        if not self.args.online:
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
            self.go('pay/result/?payApi=' + HOST)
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
                expect(self.l('body')).to_contain_text('已复制专属激活卡密')
                assert self.l('#act-unlock-btn').is_visible() == self.args.online
                if not self.args.online:
                    expect(self.l('#instructions-block')).to_contain_text(CONTACT)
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
        if not self.args.online:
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
        self.go('store/', fresh=True)
        self.p.evaluate("""() => {
          localStorage.setItem('ecom_space_store_pro','true');
          for (const key of ['ecom_space_store_orders_v1','ecom_space_store_orders'])
            localStorage.setItem(key,JSON.stringify([{orderId:'OLD-DEMO',code:'OLD'}]));
        }""")
        self.p.reload()
        expect(self.l('#store-active-bar')).to_be_hidden()
        expect(self.l('#store-orders-badge')).to_have_text('0')
        self.gifts('regular')
        self.click(GATE)
        self.p.fill('#store-code-input', 'TEST-MEMBER')
        self.click('#store-activate-form button[type=submit]')
        expect(self.l('#store-code-error')).to_contain_text('本机未找到')
        self.save('code-no-record', '#store-pro-modal')
        if not self.args.online:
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
        self.save('regular', CHECKOUT)
        self.click('input[value=bundle]')
        expect(self.l('#co-total-val')).to_have_text('¥29' if self.args.online else '¥167')
        expect(self.l('#co-prod-price')).to_contain_text('常规价 ¥168')
        expect(self.l('#co-bundle-title')).to_contain_text('常规价 ¥168')
        self.save('bundle', CHECKOUT)
        if self.args.online:
            self.create('store-pro', '#co-go-pay-btn')
            self.go('store/')
            self.click(BUY)
            self.create('chatgpt-plus', '#co-go-pay-btn')
            assert not self.requests[-1]['create']['isStorePro']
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
        self.go('pay/result/?payApi=' + HOST)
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
        if self.args.online:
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
        self.save('regression-countdown-expired', '.top-strip')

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

        # 5) ProModal: delayed response after switching plan must not redirect.
        self.go('?payApi=' + HOST, fresh=True)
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
        self.go('?payApi=' + HOST, fresh=True)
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
        self.go('pay/result/?payApi=' + HOST, fresh=True)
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
        self.go('pay/result/?payApi=' + HOST)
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
        self.go('pay/result/?payApi=' + HOST, fresh=True)
        self.lookup('EC-KEEP-PRO', 'production', 'PAID', sku='store-pro')
        self.click('#act-store-activate-btn')
        expect(self.l('#store-code-input')).to_have_value('TEST-MEMBER')
        self.click('#store-activate-form button[type=submit]')
        expect(self.l('#store-active-bar')).to_be_visible()
        self.go('pay/result/?payApi=' + HOST)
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
        self.go('pay/result/?payApi=' + HOST, fresh=True)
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
        expect(self.l('#store-toast')).to_contain_text('验证成功')
        expect(self.l('#co-prod-price')).to_have_text('¥138')
        expect(self.l('#co-total-val')).to_have_text('¥138')
        expect(self.l('#co-total-label')).to_contain_text('会员专享应付金额')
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
        if self.args.online:
            self.create('chatgpt-plus', '#co-go-pay-btn')
            payload = self.requests[-1]['create']
            assert payload['skuId'] == 'chatgpt-plus' and payload['quantity'] == 1, payload
            assert payload['isStorePro'] is True, payload
        else:
            self.click('#co-go-pay-btn')
            expect(self.l('#checkout-step-2')).to_be_visible()
            expect(self.l('#pay-order-amount')).to_have_text('¥138')
            expect(self.l('#pay-order-warranty')).to_contain_text('商店 Pro 会员权益')
            self.save('code-verify-success-order', CHECKOUT, state='verified-member-order')

    def run(self):
        for test in self.args.sections:
            getattr(self, test)()
        assert not self.errors, self.errors
        if self.args.output:
            result = dict(device=self.device, base=self.base, online=self.args.online, requests=self.requests,
                          records=self.records, pageErrors=self.errors)
            file = self.args.output / (self.device + '.json')
            file.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
        self.ctx.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--channel', default='msedge')
    parser.add_argument('--dist', type=Path, default=Path('dist'))
    parser.add_argument('--base', default='/')
    parser.add_argument('--online', action='store_true')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--sections', nargs='+', default=['prices','delivery','payments','store','content','regressions','code_verify'])
    args = parser.parse_args()
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=args.channel)
        for device in DEVICES:
            Journey(browser, device, args).run()
        browser.close()
    print('PASS', args.sections)
