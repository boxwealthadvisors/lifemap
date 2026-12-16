// This endpoint is used automatically while editing an expense. Prefer local
// suggestions. No descriptions leave LifeMap by default, even with API keys set.
const rules = [
  ['Insurance premiums', /\b(insurance|lic|mediclaim)\b/i],
  ['Loan EMI', /\b(emis?|instalments?|installments?|loan repayment)\b/i],
  ['Housing & rent', /\b(rent|housing|society maintenance)\b/i],
  ['Food & groceries', /\b(grocery|groceries|vegetables?|fruits?|milk|supermarket|ration)\b/i],
  ['Utilities & bills', /\b(electricity|power|water|gas|broadband|internet|mobile bill|recharge)\b/i],
  ['Transport & fuel', /\b(transport|fuel|petrol|diesel|taxi|cabs?|uber|ola|metro|bus|parking|tolls?)\b/i],
  ['Healthcare', /\b(healthcare|medical|medicines?|hospital|doctor|dentist|pharmacy)\b/i],
  ['Education', /\b(education|school|tuition|college|university|coaching)\b/i],
  ['Domestic help', /\b(maid|cook|driver|nanny|domestic help|housekeeping)\b/i],
  ['Dining & entertainment', /\b(dining|restaurant|cafe|movies?|cinema|zomato|swiggy)\b/i],
  ['Travel & holidays', /\b(travel|flights?|hotels?|holidays?|vacation)\b/i],
  ['Shopping & personal', /\b(shopping|clothes|clothing|salon|cosmetics)\b/i],
  ['Subscriptions', /\b(subscriptions?|netflix|spotify|ott)\b/i],
  ['Savings & investments', /\b(savings?|investments?|mutual funds?|sip|ppf|nps)\b/i],
];
const categories = [...rules.map(([category]) => category), 'Other'];

async function externalCategory(description, env, request) {
  const service = env.CLASSIFIER_SERVICE_URL;
  let url, token, payload;
  if (service) {
    // The optional service is a separate trust boundary. Never follow redirects
    // or forward a client's ID, custom categories, session or other fields.
    url = new URL(service);
    token = env.CLASSIFIER_SERVICE_TOKEN;
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        !/^[!-~]{32,256}$/.test(token || '')) return null;
    url.pathname = url.pathname.replace(/\/$/, '') + '/classify';
    payload = { description };
  } else {
    url = 'https://api.openai.com/v1/chat/completions';
    token = env.OPENAI_API_KEY;
    if (!token) return null;
    payload = {
      model: 'gpt-4o-mini', temperature: 0.2, max_tokens: 80, store: false,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Classify the expense. Return JSON with one category field from ' + JSON.stringify(categories) },
        { role: 'user', content: JSON.stringify({ description }) },
      ],
    };
  }
  const response = await request(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(payload),
  });
  if (!response.ok) return null;
  const data = await response.json();
  const result = service ? data : JSON.parse(data.choices[0].message.content);
  return categories.includes(result?.category) ? result.category : null;
}

export async function classifyExpense(description, env = process.env, request = fetch) {
  let category = rules.find(([, pattern]) => pattern.test(description))?.[0];
  // Keep common account identifiers, payment addresses and contact details local.
  // This heuristic cannot scrub arbitrary personal details, so external use is opt-in.
  if (!category && env.ENABLE_EXTERNAL_CLASSIFICATION === 'true' && !/[\p{N}@:/]/u.test(description)) {
    try {
      category = await externalCategory(description, env, request);
    } catch {
      console.warn('Expense suggestion unavailable. Using local categories.');
    }
  }
  return { category: category || 'Other', subcategory: description };
}
