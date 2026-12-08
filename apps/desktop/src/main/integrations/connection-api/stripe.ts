import { type AuthEndpoints, type CatalogRecord } from '../connection-oauth.ts';
import { id, operation, string, type Operation } from './operations.ts';

export function configureStripe(record: CatalogRecord) {
  const v = record.values;
  const headers: Record<string, string> = {};
  let endpoints: AuthEndpoints | undefined;

  if (
    v.key &&
    (!/^rk_(test|live)_[a-zA-Z0-9]+$/.test(v.key) ||
      (v.key.startsWith('rk_live_') ? 'Live' : 'Test') !== v.environment)
  )
    throw Error('Use a restricted key for the selected Stripe environment.');
  const base = 'https://api.stripe.com/v1';
  if (!['Test', 'Live'].includes(v.environment))
    throw Error('Choose a Stripe environment.');
  if (v.key) headers.Authorization = `Bearer ${v.key}`;
  else
    endpoints = {
      authorize: 'https://marketplace.stripe.com/oauth/v2/authorize',
      token: 'https://api.stripe.com/v1/oauth/token',
      scopes: '',
      pkce: false,
    };
  const money = { type: 'integer', minimum: 1, maximum: 99999999 };
  const customer = { customer_id: string };
  const currency = { type: 'string', pattern: '^[a-z]{3}$' };
  const request = {
    _requestId: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
  };
  const change = (
    name: string,
    description: string,
    method: string,
    path: string,
    properties: Record<string, object>,
  ) =>
    operation(
      name,
      description,
      method,
      path,
      { ...properties, ...request },
      {
        inputSchema: {
          type: 'object',
          properties: { ...properties, ...request },
          required: Object.keys(properties),
          additionalProperties: false,
        },
      },
    );
  const list = (
    name: string,
    description: string,
    path: string,
    required: Record<string, object>,
    parameters: (a: Record<string, unknown>) => Record<string, string>,
    optional: Record<string, object> = {},
  ) =>
    operation(
      name,
      description + ' If has_more is true, pass the last ID as starting_after.',
      'GET',
      path,
      {},
      {
        inputSchema: {
          type: 'object',
          properties: { ...required, ...optional, starting_after: string },
          required: Object.keys(required),
          additionalProperties: false,
        },
        query: (a) => ({
          ...parameters(a),
          limit: '50',
          ...(a.starting_after
            ? { starting_after: String(a.starting_after) }
            : {}),
        }),
      },
    );
  const operations: Operation[] = [
    list(
      'find_customer',
      'Find customers by exact email.',
      '/customers',
      { email: string },
      (a) => ({ email: String(a.email) }),
    ),
    operation(
      'search_customers_by_name',
      'Find Stripe customers by name. Pass next_page as page to continue. Confirm the customer before drafting a change.',
      'GET',
      '/customers/search',
      {},
      {
        inputSchema: {
          type: 'object',
          properties: { name: string, page: string },
          required: ['name'],
          additionalProperties: false,
        },
        query: (a) => ({
          query: 'name:' + JSON.stringify(a.name),
          ...(a.page ? { page: String(a.page) } : {}),
        }),
      },
    ),
    operation('get_customer', 'Read a customer', 'GET', '/customers/{id}', id),
    list(
      'list_charges',
      'Read customer charges.',
      '/charges',
      customer,
      (a) => ({ customer: String(a.customer_id) }),
    ),
    operation(
      'get_charge',
      'Read a charge and its currency',
      'GET',
      '/charges/{id}',
      id,
    ),
    list(
      'list_invoices',
      'Read customer invoices.',
      '/invoices',
      customer,
      (a) => ({ customer: String(a.customer_id) }),
    ),
    list(
      'list_subscriptions',
      'Read customer subscriptions, including inactive subscriptions.',
      '/subscriptions',
      customer,
      (a) => ({ customer: String(a.customer_id), status: 'all' }),
    ),
    operation(
      'get_subscription',
      'Read a subscription and its items',
      'GET',
      '/subscriptions/{id}',
      id,
    ),
    operation(
      'find_products',
      'Find active Stripe products by name. Pass next_page as page to continue, then use list_prices for the selected product.',
      'GET',
      '/products/search',
      {},
      {
        inputSchema: {
          type: 'object',
          properties: { name: string, page: string },
          required: ['name'],
          additionalProperties: false,
        },
        query: (a) => ({
          query: 'active:"true" AND name:' + JSON.stringify(a.name),
          ...(a.page ? { page: String(a.page) } : {}),
        }),
      },
    ),
    list(
      'list_products',
      'List active Stripe products when product search is unavailable or still indexing recent changes.',
      '/products',
      {},
      () => ({ active: 'true' }),
    ),
    list(
      'list_prices',
      'List active recurring prices for a product or exact lookup key. Confirm the currency and billing interval when several prices match.',
      '/prices',
      {},
      (a) => ({
        active: 'true',
        type: 'recurring',
        ...(a.product_id ? { product: String(a.product_id) } : {}),
        ...(a.lookup_key ? { 'lookup_keys[0]': String(a.lookup_key) } : {}),
      }),
      { product_id: string, lookup_key: string },
    ),
    operation('get_price', 'Read a plan price', 'GET', '/prices/{id}', id),
    operation('list_disputes', 'Read disputes', 'GET', '/disputes'),
    change(
      'refund_charge',
      'Refund an exact amount in minor currency units to the charge’s original payment method',
      'POST',
      '/refunds',
      { charge_id: string, ...customer, amount: money, currency },
    ),
    change(
      'cancel_subscription',
      'Cancel a subscription now or at the end of the billing period; no immediate invoice or proration',
      'POST',
      '/subscriptions/{id}',
      { ...id, ...customer, at_period_end: { type: 'boolean' } },
    ),
    change(
      'change_plan',
      'Change a single subscription item’s fixed recurring price without immediate proration',
      'POST',
      '/subscriptions/{id}',
      {
        ...id,
        ...customer,
        subscription_item_id: string,
        new_price_id: string,
        new_price_amount: { ...money, minimum: 0 },
        quantity: { type: 'integer', minimum: 1 },
        currency,
      },
    ),
    change(
      'add_credit',
      'Add customer invoice-balance credit in minor currency units',
      'POST',
      '/customers/{id}/balance_transactions',
      { ...id, amount: money, currency },
    ),
  ];

  return { base, headers, operations, endpoints };
}
