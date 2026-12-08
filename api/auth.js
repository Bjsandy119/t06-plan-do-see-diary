import { sendJson, readBody, sameOrigin, authRequest, restRequest, loadSession, registerAndSetCookies, revokeAllSessions, clearRemoteSession, clearCookies, publicUser } from '../lib/auth-server.js';

function errorMessage(status, message) { return sendJson(status === 401 ? 401 : status, { error: message }); }
function safeEmail(value) { return typeof value === 'string' ? value.trim().toLowerCase() : ''; }
function validPassword(value) { return typeof value === 'string' && value.length >= 8 && value.length <= 72; }
async function migrationStatus(accessToken) {
  return restRequest('/rpc/t07_migration_available', 'POST', {}, accessToken);
}
async function readClaim(user, accessToken) {
  const q = new URLSearchParams({ select: 'source_key,owner_id,imported_at,record_counts', source_key: 'eq.t06-v1', owner_id: 'eq.' + user.id });
  const result = await restRequest('/t07_migration_claims?' + q.toString(), 'GET', undefined, accessToken);
  if (!result.response.ok || !Array.isArray(result.data)) throw new Error('MIGRATION_STATUS_FAILED');
  return result.data[0] || null;
}
async function importT06(user, accessToken) {
  const available = await migrationStatus(accessToken);
  if (!available.response.ok) throw new Error('MIGRATION_STATUS_FAILED');
  if (available.data !== true) return { status: 409, body: { error: 'T06 자료 이관은 이미 이 계정에 지정되어 있습니다.' } };
  let claim = await readClaim(user, accessToken);
  if (claim && claim.imported_at) return { status: 200, body: { imported: true, counts: claim.record_counts || {} } };
  if (!claim) {
    const claimWrite = await restRequest('/t07_migration_claims?on_conflict=source_key', 'POST', { source_key: 't06-v1', owner_id: user.id }, accessToken, 'resolution=ignore-duplicates,return=minimal');
    if (!claimWrite.response.ok) throw new Error('MIGRATION_CLAIM_FAILED');
    claim = await readClaim(user, accessToken);
    if (!claim) return { status: 409, body: { error: 'T06 자료 이관은 이미 이 계정에 지정되어 있습니다.' } };
  }
  const tables = [
    ['t06_plans','t07_plans','id'],
    ['t06_plan_revisions','t07_plan_revisions','plan_id,revision'],
    ['t06_todos','t07_todos','id'],
    ['t06_execution_records','t07_execution_records','id'],
    ['t06_completion_records','t07_completion_records','todo_id'],
    ['t06_reflections','t07_reflections','id'],
    ['t06_plan_improvement_links','t07_plan_improvement_links','next_plan_id']
  ];
  const counts = {};
  for (const [source, destination, conflict] of tables) {
    const sourceRows = await restRequest('/' + source + '?select=*', 'GET', undefined, accessToken);
    if (!sourceRows.response.ok || !Array.isArray(sourceRows.data)) throw new Error('T06_SOURCE_READ_FAILED');
    counts[destination] = sourceRows.data.length;
    if (!sourceRows.data.length) continue;
    const rows = sourceRows.data.map(row => ({ ...row, owner_id: user.id }));
    const params = new URLSearchParams({ on_conflict: conflict });
    const imported = await restRequest('/' + destination + '?' + params.toString(), 'POST', rows, accessToken, 'resolution=ignore-duplicates,return=minimal');
    if (!imported.response.ok) throw new Error('T07_IMPORT_FAILED');
  }
  const updateQuery = new URLSearchParams({ source_key: 'eq.t06-v1', owner_id: 'eq.' + user.id });
  const updated = await restRequest('/t07_migration_claims?' + updateQuery.toString(), 'PATCH', { imported_at: new Date().toISOString(), record_counts: counts }, accessToken, 'return=minimal');
  if (!updated.response.ok) throw new Error('MIGRATION_COMPLETE_FAILED');
  return { status: 200, body: { imported: true, counts } };
}

export default async function handler(req, res) {
  const action = String(req.query.action || '').toLowerCase();
  try {
    if (action === 'session' && req.method === 'GET') {
      const session = await loadSession(req, res);
      if (!session) return sendJson(res, 401, { error: 'AUTH_REQUIRED' });
      return sendJson(res, 200, { user: publicUser(session.user), expiresAt: session.claims && session.claims.exp || null });
    }
    if (action === 'signup' && req.method === 'POST') {
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'ORIGIN_DENIED' });
      const body = readBody(req); const email = safeEmail(body.email); const password = body.password;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !validPassword(password)) return sendJson(res, 400, { error: '이메일 형식과 비밀번호 조건(8~72자)을 확인해 주세요.' });
      const result = await authRequest('/auth/v1/signup', 'POST', { email, password });
      if (!result.response.ok || !result.data || !result.data.user) return sendJson(res, 400, { error: '가입 요청을 처리할 수 없습니다. 기존 계정이면 로그인하고, 새 계정이면 이메일 확인을 완료해 주세요.' });
      if (result.data.session && result.data.session.access_token) {
        try {
          const user = await registerAndSetCookies(res, result.data.session);
          return sendJson(res, 201, { user, confirmed: true });
        } catch {
          await clearRemoteSession(result.data.session.access_token); clearCookies(res);
          return sendJson(res, 503, { error: '인증 세션을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.' });
        }
      }
      return sendJson(res, 202, { user: publicUser(result.data.user), confirmed: false, message: '새 이메일이면 확인 메일이 전송됩니다. 확인 후 로그인해 주세요.' });
    }
    if (action === 'login' && req.method === 'POST') {
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'ORIGIN_DENIED' });
      const body = readBody(req); const email = safeEmail(body.email); const password = body.password;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string') return sendJson(res, 401, { error: '로그인할 수 없습니다. 이메일 확인을 마쳤는지 함께 확인해 주세요.' });
      const result = await authRequest('/auth/v1/token?grant_type=password', 'POST', { email, password });
      if (!result.response.ok || !result.data || !result.data.access_token) return sendJson(res, 401, { error: '로그인할 수 없습니다. 이메일 확인을 마쳤는지 함께 확인해 주세요.' });
      try {
        const user = await registerAndSetCookies(res, result.data);
        return sendJson(res, 200, { user });
      } catch {
        await clearRemoteSession(result.data.access_token); clearCookies(res);
        return sendJson(res, 503, { error: '인증 세션을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.' });
      }
    }
    if (action === 'logout' && req.method === 'POST') {
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'ORIGIN_DENIED' });
      const session = await loadSession(req, res);
      if (!session) { clearCookies(res); return sendJson(res, 200, { loggedOut: true }); }
      try { await revokeAllSessions(session.user, session.accessToken); }
      catch { return sendJson(res, 503, { error: '서버 세션 무효화가 확인되지 않아 로그아웃을 완료하지 못했습니다.' }); }
      await clearRemoteSession(session.accessToken); clearCookies(res);
      return sendJson(res, 200, { loggedOut: true });
    }
    if (action === 'password' && req.method === 'POST') {
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'ORIGIN_DENIED' });
      const session = await loadSession(req, res);
      if (!session) return sendJson(res, 401, { error: 'AUTH_REQUIRED' });
      const body = readBody(req); const password = body.newPassword;
      if (!validPassword(password)) return sendJson(res, 400, { error: '새 비밀번호는 8~72자로 입력해 주세요.' });
      try { await revokeAllSessions(session.user, session.accessToken); }
      catch { return sendJson(res, 503, { error: '기존 세션을 무효화하지 못해 비밀번호를 바꾸지 않았습니다.' }); }
      const updated = await authRequest('/auth/v1/user', 'PUT', { password }, session.accessToken);
      if (!updated.response.ok) { await clearRemoteSession(session.accessToken); clearCookies(res); return sendJson(res, 400, { error: '비밀번호 변경에 실패했습니다. 기존 계정으로 다시 로그인해 주세요.' }); }
      await clearRemoteSession(session.accessToken); clearCookies(res);
      return sendJson(res, 200, { changed: true, message: '비밀번호를 바꿨고 모든 기존 세션을 무효화했습니다. 새 비밀번호로 다시 로그인해 주세요.' });
    }
    if (action === 'delete-account' && req.method === 'POST') {
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'ORIGIN_DENIED' });
      const session = await loadSession(req, res);
      if (!session) return sendJson(res, 401, { error: 'AUTH_REQUIRED' });
      const deleted = await restRequest('/rpc/t07_delete_my_account', 'POST', {}, session.accessToken);
      if (!deleted.response.ok) return sendJson(res, 500, { error: '계정을 삭제하지 못했습니다. 데이터는 보존되어 있습니다.' });
      await clearRemoteSession(session.accessToken); clearCookies(res);
      return sendJson(res, 200, { deleted: true, message: '계정과 T07 자료를 삭제했습니다.' });
    }
    if (action === 'migration-status' && req.method === 'GET') {
      const session = await loadSession(req, res);
      if (!session) return sendJson(res, 401, { error: 'AUTH_REQUIRED' });
      const result = await migrationStatus(session.accessToken);
      if (!result.response.ok) return sendJson(res, 503, { error: '자료 이관 상태를 확인하지 못했습니다.' });
      const claim = await readClaim(session.user, session.accessToken).catch(() => null);
      return sendJson(res, 200, { available: result.data === true, imported: Boolean(claim && claim.imported_at), claimed: Boolean(claim), counts: claim && claim.record_counts || {} });
    }
    if (action === 'migrate-t06' && req.method === 'POST') {
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'ORIGIN_DENIED' });
      const session = await loadSession(req, res);
      if (!session) return sendJson(res, 401, { error: 'AUTH_REQUIRED' });
      const result = await importT06(session.user, session.accessToken);
      return sendJson(res, result.status, result.body);
    }
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  } catch {
    return sendJson(res, 500, { error: '서버 요청을 처리하지 못했습니다. 비밀번호나 토큰은 기록되지 않습니다.' });
  }
}
