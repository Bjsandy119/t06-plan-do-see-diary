import { sendJson, sameOrigin, loadSession, restRequest, publishableKey } from '../lib/auth-server.js';

const TABLES = {
  t07_plans: { table: 't07_plans', id: 'id', filters: ['id','deleted_at'], orders: ['updated_at','created_at','start_date','end_date'] },
  t07_plan_revisions: { table: 't07_plan_revisions', id: 'id', filters: ['id','plan_id'], orders: ['saved_at','revision'] },
  t07_todos: { table: 't07_todos', id: 'id', filters: ['id','plan_id','deleted_at','status','priority'], orders: ['created_at','updated_at','due_date','title'] },
  t07_execution_records: { table: 't07_execution_records', id: 'id', filters: ['id','todo_id'], orders: ['started_at','ended_at','created_at'] },
  t07_completion_records: { table: 't07_completion_records', id: 'todo_id', filters: ['todo_id','active'], orders: ['completed_at','updated_at'] },
  t07_reflections: { table: 't07_reflections', id: 'id', filters: ['id','plan_id','period_start','period_end'], orders: ['updated_at','created_at','period_start'] },
  t07_plan_improvement_links: { table: 't07_plan_improvement_links', id: 'next_plan_id', filters: ['next_plan_id','source_reflection_id'], orders: ['created_at'] }
};
const CONFLICTS = new Set(['id','todo_id','plan_id,period_start,period_end','plan_id,revision','next_plan_id']);
function first(value) { return Array.isArray(value) ? value[0] : value; }
function safeFilter(raw) {
  if (typeof raw !== 'string' || raw.length > 240 || !/^(eq|is)\.[A-Za-z0-9_:.@+-]+$/.test(raw)) return null;
  return raw;
}
function toRows(body, ownerId) {
  const list = Array.isArray(body) ? body : [body];
  return list.map(row => { const copy = { ...(row || {}) }; delete copy.owner_id; copy.owner_id = ownerId; return copy; });
}
function safeSelect(value) {
  const select = typeof value === 'string' ? value : '*';
  return select === '*' || /^[a-z_][a-z0-9_]*(,[a-z_][a-z0-9_]*)*$/i.test(select) ? select : null;
}
function postgrestError(status) {
  if (status === 401 || status === 403) return { status: 403, message: 'ACCESS_DENIED' };
  if (status === 404) return { status: 404, message: 'NOT_FOUND' };
  if (status === 409) return { status: 409, message: 'CONFLICT' };
  if (status === 400 || status === 422) return { status: 400, message: 'INVALID_REQUEST' };
  return { status: 502, message: 'DATA_SERVICE_UNAVAILABLE' };
}

export default async function handler(req, res) {
  const resource = String(first(req.query.resource) || '');
  const spec = TABLES[resource];
  if (!spec) return sendJson(res, 404, { error: 'NOT_FOUND' });
  const method = req.method;
  if (!['GET','POST','PATCH','DELETE'].includes(method)) { res.setHeader('Allow','GET, POST, PATCH, DELETE'); return sendJson(res,405,{error:'METHOD_NOT_ALLOWED'}); }
  if (method !== 'GET' && !sameOrigin(req)) return sendJson(res,403,{error:'ORIGIN_DENIED'});
  const session = await loadSession(req,res);
  if (!session) return sendJson(res,401,{error:'AUTH_REQUIRED'});
  const params = new URLSearchParams();
  const select = safeSelect(first(req.query.select));
  if (!select) return sendJson(res,400,{error:'INVALID_SELECT'});
  params.set('select',select);
  for (const column of spec.filters) {
    const value = first(req.query[column]);
    if (value === undefined) continue;
    const safe = safeFilter(String(value));
    if (!safe) return sendJson(res,400,{error:'INVALID_FILTER'});
    params.set(column,safe);
  }
  params.set('owner_id','eq.'+session.user.id);
  const pathId = first(req.query.id);
  if (pathId !== undefined) {
    if (typeof pathId !== 'string' || !/^[0-9a-f-]{36}$/i.test(pathId)) return sendJson(res,400,{error:'INVALID_ID'});
    params.set(spec.id,'eq.'+pathId);
  }
  const order = first(req.query.order);
  if (order !== undefined) {
    const match = /^([a-z_][a-z0-9_]*)\.(asc|desc)$/i.exec(String(order));
    if (!match || !spec.orders.includes(match[1])) return sendJson(res,400,{error:'INVALID_ORDER'});
    params.set('order',match[1]+'.'+match[2]);
  }
  const conflict = first(req.query.on_conflict);
  if (method === 'POST' && conflict !== undefined) {
    if (!CONFLICTS.has(String(conflict))) return sendJson(res,400,{error:'INVALID_CONFLICT_TARGET'});
    params.set('on_conflict',String(conflict));
  }
  if (method === 'PATCH' || method === 'DELETE') {
    const primary = params.get(spec.id);
    if (!primary || !primary.startsWith('eq.')) return sendJson(res,400,{error:'ROW_ID_REQUIRED'});
  }
  let body;
  if (method === 'POST' || method === 'PATCH') {
    body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return sendJson(res,400,{error:'INVALID_JSON'}); } }
    if (!body || typeof body !== 'object') body = {};
    if (method === 'POST') body = toRows(body,session.user.id);
    else { body = { ...(body || {}) }; delete body.owner_id; }
  }
  const query = params.toString();
  const prefer = method === 'POST' && conflict ? 'resolution=merge-duplicates,return=representation' : (method === 'GET' ? undefined : 'return=representation');
  const result = await restRequest('/' + spec.table + '?' + query,method,body,session.accessToken,prefer);
  if (!result.response.ok) {
    const mapped = postgrestError(result.response.status);
    return sendJson(res,mapped.status,{error:mapped.message});
  }
  const rows = Array.isArray(result.data) ? result.data : (result.data == null ? [] : [result.data]);
  const mode = String(req.headers['x-result-mode'] || 'many');
  if (mode === 'single') {
    if (rows.length === 0) return sendJson(res,404,{error:'NOT_FOUND'});
    if (rows.length !== 1) return sendJson(res,409,{error:'EXPECTED_ONE_ROW'});
    return sendJson(res,200,rows[0]);
  }
  if (mode === 'maybe-single') {
    if (rows.length > 1) return sendJson(res,409,{error:'EXPECTED_AT_MOST_ONE_ROW'});
    return sendJson(res,200,rows[0] || null);
  }
  return sendJson(res,200,rows);
}
