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
            assert body['returnUrl'].startswith(self.root + 'pay/result/')
            amount = PRICES[sku] if sku in PRICES else (138 if body['isStorePro'] else 168)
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

    def create(self, sku, selector='#pro-alipay-submit-btn'):
        self.click(selector)
        self.p.wait_for_url(HOST + '/fixture/' + sku)
        body = self.requests[-1]['create']
        assert body['skuId'] == sku and body['quantity'] == 1
        self.save('local-redirect-' + sku, 'body', False, payload=body)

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

    def lookup(self, oid, mode='sandbox', status='PAID', http=200, sku='pro-lifetime'):
        data = dict(ok=True, mode=mode, orderNo=oid, status=status, quantity=1, amount='99.00',
                    skuTitle='本地样例', bizType='store' if sku == 'store-pro' else 'membership',
                    skuId=sku, activationCode='TEST-CLAIM', paidAt='2026-01-01T10:00:00Z',
                    instructions='测试数据中的发卡说明', message='测试数据中的交易话术')
        if status == 'REFUNDED':
            data['refundedAmount'] = '85.00'
        if status not in ('PAID', 'PAID_WAIT_RESTOCK', 'REFUNDED'):
            data.pop('paidAt')
        if sku == 'store-pro':
            data.update(amount='29.00', activationCode='TEST-MEMBER')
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
        expect(self.l('#co-warranty-line')).to_contain_text('常规单不含')
        self.save('regular', CHECKOUT)
        self.click('input[value=bundle]')
        expect(self.l('#co-total-val')).to_have_text('¥29' if self.args.online else '¥167')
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
        self.go('tools/roi-calculator/')
        expect(self.l('#roi-profit')).to_have_text('¥8.96')
        self.click('[data-preset=womenswear]')
        expect(self.l('#roi-profit')).to_contain_text('0.46')
        self.click('#roi-save-btn')
        self.click('[data-preset=beauty]')
        self.click('[data-history-apply]')
        expect(self.l('#roi-profit')).to_contain_text('0.46')
        self.save('roi-history', '#roi-profit')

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
    parser.add_argument('--sections', nargs='+', default=['prices','delivery','payments','store','content'])
    args = parser.parse_args()
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=args.channel)
        for device in DEVICES:
            Journey(browser, device, args).run()
        browser.close()
    print('PASS', args.sections)
