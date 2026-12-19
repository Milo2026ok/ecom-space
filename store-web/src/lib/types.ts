export type PurchaseMode = 'guest' | 'member_only';
export type CheckoutMode = 'online' | 'manual' | 'inquiry';

export interface StoreProductContent {
  detailMd: string;
  usageSteps: string[];
  deliveryNote: string;
}

export interface StoreTutorialSummary {
  slug: string;
  title: string;
  summary: string;
  coverUrl?: string;
  relatedSkus: string[];
  sortOrder: number;
  updatedAt?: string;
}

export interface StoreTutorialDetail extends StoreTutorialSummary {
  contentMd: string;
}

export interface StoreProduct {
  skuId: string;
  spuId: string;
  name: string;
  subtitle: string;
  category: string;
  spec: string;
  specLabel: string;
  specSortOrder: number;
  isDefaultSpec: boolean;
  imageUrl: string;
  priceCents: number;
  memberPriceCents: number;
  originalPriceCents: number;
  purchaseMode: PurchaseMode;
  memberOnly: boolean;
  deliveryLabel: string;
  tutorialSlug: string | null;
  content: StoreProductContent;
  badges: string[];
  features: string[];
  badge: string;
  promoTag: string;
  active: boolean;
  stockStatus: 'in_stock' | 'low_stock' | 'out_of_stock';
  stockRemaining: number;
  checkoutMode: CheckoutMode;
  fulfillmentKind: string;
  requiresAccountInput: boolean;
  accountInputLabel: string;
  sortOrder: number;
}

export interface StoreSpuGroup {
  spuId: string;
  title: string;
  subtitle: string;
  description: string;
  category: string;
  imageUrl: string;
  badge: string;
  promoTag: string;
  sortOrder: number;
  defaultSkuId: string;
  hasMultipleSpecs: boolean;
  specCount: number;
  minPriceCents: number;
  minMemberPriceCents: number;
  skus: StoreProduct[];
}

export interface StorePromoItem {
  id?: string;
  enabled: boolean;
  text: string;
  endsAt?: string;
  ctaText?: string;
  ctaSku?: string;
  ctaHref?: string;
}

export interface StoreQuotaPolicy {
  monthlyLimit: number;
  annualLimit: number;
}

export interface StoreQuotaState {
  monthlyLimit: number;
  monthlyUsed: number;
  monthlyRemaining: number | null;
  annualLimit: number;
  annualUsed: number;
  annualRemaining: number | null;
  eligible: boolean;
  exceededType: 'monthly' | 'annual' | null;
  countsThisOrder?: number;
}

export interface StoreMembershipInfo {
  active: boolean;
  expiresAt: string | null;
  orderId?: string | null;
  skuId?: string | null;
  remainingDays?: number | null;
}

export interface StoreUserInfo {
  userId?: string;
  email: string;
  displayName?: string | null;
  emailVerified?: boolean;
}

export interface StoreSessionState {
  authenticated: boolean;
  user: StoreUserInfo | null;
  membership: StoreMembershipInfo | null;
  quota: StoreQuotaState | null;
  cookieMode?: 'cookie' | 'bearer';
}

export interface StoreCatalogSettings {
  memberQuotaPolicy: StoreQuotaPolicy;
  onlineEnabled: boolean;
  confirmedSkus: string[];
  accountsEnabled: boolean;
  cookieMode: 'cookie' | 'bearer';
  contactWechat: string;
  afterSaleNotice: string;
  promoBanner?: StorePromoItem | null;
}

export interface StoreCatalogData {
  products: StoreProduct[];
  spuGroups: StoreSpuGroup[];
  settings: StoreCatalogSettings;
  promos: StorePromoItem[];
  tutorials: StoreTutorialSummary[];
  membershipSku: StoreProduct | null;
}

export interface GuestCartEntry {
  skuId: string;
  quantity: number;
}

export interface CartItemView {
  skuId: string;
  spuId: string;
  name: string;
  specLabel: string;
  imageUrl: string;
  category: string;
  quantity: number;
  unitPriceCents: number;
  memberPriceCents: number;
  appliedUnitPriceCents: number;
  originalUnitPriceCents: number;
  purchaseMode: PurchaseMode;
  stockStatus: 'in_stock' | 'low_stock' | 'out_of_stock';
  stockRemaining: number;
  deliveryLabel: string;
  lineAmountCents: number;
  available: boolean;
  reason: string | null;
}

export interface CartSummary {
  itemCount: number;
  totalQuantity: number;
  subtotalCents: number;
  memberSubtotalCents: number;
  guestSubtotalCents: number;
  unavailableCount: number;
}

export interface CartData {
  items: CartItemView[];
  summary: CartSummary;
  source: 'server' | 'guest';
}

export interface CheckoutQuoteItem {
  skuId: string;
  spuId: string;
  name: string;
  specLabel: string;
  quantity: number;
  unitPriceCents: number;
  originalUnitPriceCents: number;
  memberPriced: boolean;
  lineSubtotalCents: number;
  lineDiscountCents: number;
  lineAmountCents: number;
  available: boolean;
  reason: string | null;
  purchaseMode: PurchaseMode;
  deliveryLabel: string;
}

export interface CheckoutQuoteCoupon {
  code: string;
  title?: string;
  discountCents: number;
  valid: boolean;
  reason?: string | null;
}

export interface CheckoutQuote {
  items: CheckoutQuoteItem[];
  subtotalCents: number;
  productDiscountCents: number;
  membershipCents: number;
  totalCents: number;
  memberSavingsCents: number;
  pricingTier: 'member' | 'guest' | 'guest_fallback' | 'non_member';
  quotaFallbackReason: string | null;
  bundleMembershipIncluded: boolean;
  bundleEligible: boolean;
  coupon: CheckoutQuoteCoupon | null;
  quota: StoreQuotaState | null;
  expiresAt: string;
}

export interface OrderLineItem {
  lineNo?: number;
  skuId: string;
  spuId?: string;
  name: string;
  specLabel?: string;
  quantity: number;
  unitPriceCents: number;
  lineAmountCents: number;
  fulfillmentStatus: string;
  deliveryCode?: string;
  voucherCode?: string;
  usageSteps?: string[];
  tutorialSlug?: string | null;
}

export interface OrderSummary {
  orderId: string;
  status: string;
  fulfillmentStatus: string;
  amountCents: number;
  itemCount: number;
  skuName: string;
  createdAt: string;
  paidAt?: string | null;
  items?: OrderLineItem[];
}

export interface OrderDetail extends OrderSummary {
  subtotalCents?: number;
  discountCents?: number;
  couponCode?: string | null;
  contact?: string;
  accountInfo?: string;
  instructions?: string;
  deliveryCode?: string;
  voucherCode?: string;
  expiresAt?: string | null;
  payRedirectUrl?: string;
  items: OrderLineItem[];
}

export interface AccountOverview {
  user: StoreUserInfo;
  membership: StoreMembershipInfo;
  quota: StoreQuotaState;
  orderCount: number;
  latestOrders: OrderSummary[];
}

export interface GuestLookupResult {
  contact: string;
  membership: StoreMembershipInfo & { quota?: StoreQuotaState | null };
  orders: OrderDetail[];
}

export interface StoreTermsData {
  termsTitle: string;
  termsContent: string;
  afterSaleNotice: string;
  contactWechat: string;
  memberQuotaPolicy: StoreQuotaPolicy;
  updatedAt: string;
}
