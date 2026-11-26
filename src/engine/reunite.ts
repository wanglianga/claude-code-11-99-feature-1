import { fmtTime } from './format';
import type {
  ClaimAuthorization,
  Command,
  DualReviewSession,
  HandoverRecord,
  HandoverVoucher,
  Incident,
  InvariantResult,
  Receipt,
  RequestStatus,
  ReunitePerson,
  SearchRequest,
  ShelterState,
} from './types';

/**
 * 失散家庭团聚 · 受控交接——领域逻辑。
 *
 * 核心约束：
 * - 软件只呈现候选与已核准授权，不按姓名/年龄/照片相似度自动认定亲属，
 *   也绝不把「找到候选」显示为「已经团聚」；
 * - 两条授权执行路径（一次性凭证 / 现场双审）都只执行已批准的人员范围，
 *   交接前必须核对实际领回人，凭证（二维码）本身不证明亲属关系；
 * - 每个待团聚人员只允许一个有效交接结果；并发确认在事务内重核，后到者收到冲突；
 * - 领回范围更正 → 旧凭证立即失效；凭证遗失须吊销后补发，不会同时存在两个可用副本；
 * - 撤销授权不影响已交接者（不能回到可再次领回状态），未交接者仍有人照护；
 * - 错误交接不自动回滚，进入人工事故处理。
 */

type ReceiptSink = (kind: string, summary: string, lines?: string[], extra?: Partial<Receipt>) => Receipt;

function uid(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `id-${Math.random().toString(36).slice(2)}`;
}

export const REQUEST_STATUS_LABEL: Record<RequestStatus, string> = {
  pending: '待审核',
  need_more: '待补材料',
  conflict: '证据冲突',
  approved: '已核准',
};

export const PERSON_STATUS_LABEL: Record<ReunitePerson['status'], string> = {
  in_care: '照护中',
  handed_over: '已交接',
  incident: '事故处理中',
};

export const AUTH_STATUS_LABEL: Record<ClaimAuthorization['status'], string> = {
  active: '有效',
  revoked: '已撤销',
  superseded: '已被更正取代',
};

export const VOUCHER_STATUS_LABEL: Record<HandoverVoucher['status'], string> = {
  issued: '有效',
  redeemed: '已核销',
  revoked: '已吊销',
  superseded: '已失效',
};

export const HANDOVER_STATUS_LABEL: Record<HandoverRecord['status'], string> = {
  completed: '已完成',
  disputed: '错误交接·事故处理中',
  confirmed: '事故复核·交接无误',
  reversed: '事故处理·已撤销',
};

// ---------------------------------------------------------------------------
// 派生计算（UI 与引擎共用同一口径）
// ---------------------------------------------------------------------------

export function personById(state: ShelterState, id: string): ReunitePerson {
  const p = state.persons.find((x) => x.id === id);
  if (!p) throw new Error(`待团聚人员不存在: ${id}`);
  return p;
}

export function requestById(state: ShelterState, id: string): SearchRequest {
  const r = state.requests.find((x) => x.id === id);
  if (!r) throw new Error(`寻找申请不存在: ${id}`);
  return r;
}

export function authById(state: ShelterState, id: string): ClaimAuthorization {
  const a = state.authorizations.find((x) => x.id === id);
  if (!a) throw new Error(`领回授权不存在: ${id}`);
  return a;
}

export function staffName(state: ShelterState, staffId: string): string {
  return state.staff.find((s) => s.id === staffId)?.name ?? staffId;
}

/** 授权当前的有效凭证（最多一个） */
export function activeVoucherOf(state: ShelterState, authorizationId: string): HandoverVoucher | undefined {
  return state.vouchers.find((v) => v.authorizationId === authorizationId && v.status === 'issued');
}

export function voucherByCode(state: ShelterState, code: string): HandoverVoucher | undefined {
  const normalized = code.trim().toUpperCase();
  return state.vouchers.find((v) => v.code.toUpperCase() === normalized);
}

/**
 * 人员的有效交接结果（reversed 不算——事故处理撤销后人员回到照护名单，
 * 可重新走授权流程；disputed 仍算有效交接，事故处理期间不可重复交接）。
 */
export function effectiveHandoverOf(state: ShelterState, personId: string): HandoverRecord | undefined {
  return state.handovers.find((h) => h.personIds.includes(personId) && h.status !== 'reversed');
}

/** 授权当前等待第二复核人的双审会话 */
export function waitingSessionOf(state: ShelterState, authorizationId: string): DualReviewSession | undefined {
  return state.dualSessions.find((s) => s.authorizationId === authorizationId && s.status === 'waiting_second');
}

/**
 * 候选呈现：仅按登记姓名列出照护名单中姓名相符的人员。
 * 这只是「可能相关」的列表，不构成任何亲属认定；界面必须提示须人工核验，
 * 且不得把候选显示为「已团聚」。
 */
export function candidatesFor(state: ShelterState, req: SearchRequest): ReunitePerson[] {
  const target = req.targetName.trim();
  return state.persons.filter(
    (p) => p.status === 'in_care' && (p.name === target || p.name.includes(target) || target.includes(p.name)),
  );
}

/**
 * 公开寻找列表（脱敏）：只暴露接待编号与基本特征，
 * 不包含房间位置、同行家庭、核验材料等任何内部信息。
 */
export function publicSearchList(state: ShelterState): { receptionNo: string; name: string; age: number }[] {
  return state.persons
    .filter((p) => p.status === 'in_care')
    .map((p) => ({ receptionNo: p.receptionNo, name: p.name, age: p.age }));
}

// ---------------------------------------------------------------------------
// 命令处理
// ---------------------------------------------------------------------------

type ReuniteCommand = Extract<
  Command,
  {
    type:
      | 'RegisterPerson'
      | 'RegisterRequest'
      | 'ReviewRequest'
      | 'CorrectAuthorization'
      | 'RevokeAuthorization'
      | 'IssueVoucher'
      | 'RevokeVoucher'
      | 'ReissueVoucher'
      | 'RedeemVoucher'
      | 'StartDualReview'
      | 'ConfirmDualReview'
      | 'MarkHandoverError'
      | 'ResolveIncident';
  }
>;

export function dispatchReunite(state: ShelterState, cmd: ReuniteCommand, R: ReceiptSink): string | undefined {
  switch (cmd.type) {
    case 'RegisterPerson':
      return hRegisterPerson(state, cmd, R);
    case 'RegisterRequest':
      return hRegisterRequest(state, cmd, R);
    case 'ReviewRequest':
      return hReviewRequest(state, cmd, R);
    case 'CorrectAuthorization':
      return hCorrectAuthorization(state, cmd, R);
    case 'RevokeAuthorization':
      return hRevokeAuthorization(state, cmd, R);
    case 'IssueVoucher':
      return hIssueVoucher(state, cmd, R);
    case 'RevokeVoucher':
      return hRevokeVoucher(state, cmd, R);
    case 'ReissueVoucher':
      return hReissueVoucher(state, cmd, R);
    case 'RedeemVoucher':
      return hRedeemVoucher(state, cmd, R);
    case 'StartDualReview':
      return hStartDualReview(state, cmd, R);
    case 'ConfirmDualReview':
      return hConfirmDualReview(state, cmd, R);
    case 'MarkHandoverError':
      return hMarkHandoverError(state, cmd, R);
    case 'ResolveIncident':
      return hResolveIncident(state, cmd, R);
  }
}

function nextNo(items: { receptionNo?: string; reqNo?: string }[], prefix: string): string {
  let max = 1000;
  for (const it of items) {
    const raw = it.receptionNo ?? it.reqNo ?? '';
    const m = raw.match(/(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${max + 1}`;
}

function genVoucherCode(state: ShelterState): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混淆字符
  for (;;) {
    const raw = uid().replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
    let code = '';
    for (const ch of raw) {
      const idx = ch.charCodeAt(0) % alphabet.length;
      code += alphabet[idx];
      if (code.length === 8) break;
    }
    const formatted = `V-${code.slice(0, 4)}-${code.slice(4)}`;
    if (!state.vouchers.some((v) => v.code === formatted)) return formatted;
  }
}

function hRegisterPerson(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'RegisterPerson' }>,
  R: ReceiptSink,
): string | undefined {
  const { name, age, familyId, note } = cmd.input;
  if (!name.trim()) return '姓名不能为空';
  if (!Number.isInteger(age) || age < 0 || age > 120) return '年龄须为 0-120 的整数';
  if (familyId && !state.families.some((f) => f.id === familyId)) return '同行家庭不存在';
  const person: ReunitePerson = {
    id: uid(),
    receptionNo: nextNo(state.persons, 'P'),
    name: name.trim(),
    age,
    familyId: familyId || undefined,
    note: note?.trim() || undefined,
    status: 'in_care',
    registeredAt: state.virtualNow,
  };
  state.persons.push(person);
  const fam = familyId ? state.families.find((f) => f.id === familyId) : undefined;
  R('person_registered', `待团聚人员登记：${person.name}（${person.age}岁），接待编号 ${person.receptionNo}`, [
    fam ? `同行家庭：${fam.name}（人员交接不影响该家庭其他成员的入住状态）` : '无同行家庭记录',
    '已进入现场照护名单；公开寻找列表仅显示接待编号与基本特征',
  ]);
  return undefined;
}

function hRegisterRequest(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'RegisterRequest' }>,
  R: ReceiptSink,
): string | undefined {
  const { claimantName, claimantIdNo, relation, targetName, targetAge, materials } = cmd.input;
  if (!claimantName.trim()) return '申请人姓名不能为空';
  if (!claimantIdNo.trim()) return '证件号不能为空（虚构示例）';
  if (!relation.trim()) return '请填写声称关系';
  if (!targetName.trim()) return '请填写寻找对象姓名';
  if (!Number.isInteger(targetAge) || targetAge < 0 || targetAge > 120) return '寻找对象年龄须为 0-120 的整数';
  const req: SearchRequest = {
    id: uid(),
    reqNo: nextNo(state.requests, 'REQ'),
    claimantName: claimantName.trim(),
    claimantIdNo: claimantIdNo.trim(),
    relation: relation.trim(),
    targetName: targetName.trim(),
    targetAge,
    materials: materials.map((m) => m.trim()).filter(Boolean),
    status: 'pending',
    createdAt: state.virtualNow,
  };
  state.requests.push(req);
  R('request_registered', `寻找申请登记：${req.claimantName} 寻找「${req.targetName}」（${req.targetAge}岁），申请编号 ${req.reqNo}`, [
    `提交材料：${req.materials.length ? req.materials.join('、') : '（无）'}`,
    '申请进入人工核验队列；系统只呈现候选，不作自动亲属认定',
  ]);
  return undefined;
}

function hReviewRequest(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'ReviewRequest' }>,
  R: ReceiptSink,
): string | undefined {
  const req = requestById(state, cmd.requestId);
  if (req.status === 'approved') return '该申请已核准，如需调整请使用「更正领回范围」';
  if (cmd.decision === 'approve') {
    const personIds = [...new Set(cmd.personIds ?? [])];
    if (!personIds.length) return '核准时须指定可领回人员范围（人工确认）';
    for (const pid of personIds) {
      const p = personById(state, pid);
      if (p.status !== 'in_care') return `人员「${p.name}」当前不在照护名单中，不能纳入领回范围`;
    }
    req.status = 'approved';
    req.reviewedAt = state.virtualNow;
    req.reviewNote = cmd.note?.trim() || undefined;
    const auth: ClaimAuthorization = {
      id: uid(),
      requestId: req.id,
      version: 1,
      claimantName: req.claimantName,
      claimantIdNo: req.claimantIdNo,
      relation: req.relation,
      scope: personIds,
      status: 'active',
      createdAt: state.virtualNow,
    };
    state.authorizations.push(auth);
    const names = personIds.map((pid) => personById(state, pid).name).join('、');
    R('request_approved', `人工核验通过：${req.claimantName} 与 ${names} 的亲属关系经现场材料人工确认`, [
      `可领回范围（${personIds.length}人）：${names}`,
      '授权已生效，可选择执行方式：预先签发一次性凭证，或交接时现场双审',
      '注意：系统仅呈现候选与已核准授权，亲属关系由审核员人工确认',
    ]);
    return undefined;
  }
  req.status = cmd.decision === 'need_more' ? 'need_more' : 'conflict';
  req.reviewedAt = state.virtualNow;
  req.reviewNote = cmd.note?.trim() || undefined;
  const label = req.status === 'need_more' ? '待补材料' : '证据冲突';
  R('request_reviewed', `人工核验：${req.claimantName} 寻找「${req.targetName}」→ ${label}`, [
    cmd.note?.trim() ? `审核备注：${cmd.note.trim()}` : '（无备注）',
    req.status === 'need_more' ? '材料补齐后可重新提交人工核验' : '证据矛盾未消除前不会核准，系统不作自动认定',
  ]);
  return undefined;
}

/** 授权失效时的连带处理：有效凭证立即失效、等待中的双审会话取消 */
function deactivateAuthorization(
  state: ShelterState,
  auth: ClaimAuthorization,
  status: 'revoked' | 'superseded',
  lines: string[],
): void {
  auth.status = status;
  if (status === 'revoked') auth.revokedAt = state.virtualNow;
  for (const v of state.vouchers.filter((x) => x.authorizationId === auth.id && x.status === 'issued')) {
    v.status = 'superseded';
    lines.push(`一次性凭证 ${v.code} 已立即失效`);
  }
  for (const s of state.dualSessions.filter(
    (x) => x.authorizationId === auth.id && x.status === 'waiting_second',
  )) {
    s.status = 'cancelled';
    lines.push(`等待中的现场双审会话已取消（第一复核人：${staffName(state, s.initiatedBy)}）`);
  }
}

function hCorrectAuthorization(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'CorrectAuthorization' }>,
  R: ReceiptSink,
): string | undefined {
  const auth = authById(state, cmd.authorizationId);
  if (auth.status !== 'active') return `授权当前状态（${AUTH_STATUS_LABEL[auth.status]}）不能更正`;
  const personIds = [...new Set(cmd.personIds)];
  if (!personIds.length) return '更正后的领回范围不能为空';
  for (const pid of personIds) {
    const p = personById(state, pid);
    if (p.status !== 'in_care') return `人员「${p.name}」当前不在照护名单中，不能纳入更正后的范围`;
  }
  if (!cmd.reason.trim()) return '请填写更正原因';
  const lines: string[] = [];
  deactivateAuthorization(state, auth, 'superseded', lines);
  const next: ClaimAuthorization = {
    id: uid(),
    requestId: auth.requestId,
    version: auth.version + 1,
    claimantName: auth.claimantName,
    claimantIdNo: auth.claimantIdNo,
    relation: auth.relation,
    scope: personIds,
    status: 'active',
    createdAt: state.virtualNow,
    correctionOf: auth.id,
    correctionReason: cmd.reason.trim(),
  };
  auth.supersededBy = next.id;
  state.authorizations.push(next);
  const oldNames = auth.scope.map((pid) => personById(state, pid).name).join('、');
  const newNames = personIds.map((pid) => personById(state, pid).name).join('、');
  R('authorization_corrected', `领回范围已更正：${auth.claimantName}（第${auth.version}版 → 第${next.version}版）`, [
    `更正原因：${cmd.reason.trim()}`,
    `原范围：${oldNames} → 新范围：${newNames}`,
    ...lines,
    '更正记录保留可追溯；已交接人员不受更正影响',
  ]);
  return undefined;
}

function hRevokeAuthorization(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'RevokeAuthorization' }>,
  R: ReceiptSink,
): string | undefined {
  const auth = authById(state, cmd.authorizationId);
  if (auth.status !== 'active') return `授权当前状态（${AUTH_STATUS_LABEL[auth.status]}）不能撤销`;
  if (!cmd.reason.trim()) return '请填写撤销原因';
  auth.revokeReason = cmd.reason.trim();
  const lines: string[] = [];
  deactivateAuthorization(state, auth, 'revoked', lines);
  const handedOver = auth.scope.filter((pid) => personById(state, pid).status === 'handed_over');
  const inCare = auth.scope.filter((pid) => personById(state, pid).status === 'in_care');
  lines.push(
    inCare.length
      ? `未交接人员（${inCare.map((pid) => personById(state, pid).name).join('、')}）仍有人照护，留在照护名单`
      : '范围内人员均已交接',
  );
  if (handedOver.length)
    lines.push(
      `已交接人员（${handedOver.map((pid) => personById(state, pid).name).join('、')}）的交接结果不受撤销影响，不能回到可再次领回状态`,
    );
  R('authorization_revoked', `授权已撤销：${auth.claimantName}（原因：${cmd.reason.trim()}）`, lines);
  return undefined;
}

function hIssueVoucher(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'IssueVoucher' }>,
  R: ReceiptSink,
): string | undefined {
  const auth = authById(state, cmd.authorizationId);
  if (auth.status !== 'active') return `授权当前状态（${AUTH_STATUS_LABEL[auth.status]}）不能签发凭证`;
  if (activeVoucherOf(state, auth.id)) return '该授权已存在有效凭证，同一授权最多一个有效凭证；如需更换请先吊销或走遗失补发';
  const remaining = auth.scope.filter((pid) => personById(state, pid).status === 'in_care');
  if (!remaining.length) return '授权范围内人员均已交接，无需签发凭证';
  const v: HandoverVoucher = {
    id: uid(),
    authorizationId: auth.id,
    code: genVoucherCode(state),
    status: 'issued',
    issuedAt: state.virtualNow,
  };
  state.vouchers.push(v);
  R('voucher_issued', `一次性交接凭证已签发：${v.code}（领回人：${auth.claimantName}）`, [
    `可领回范围：${remaining.map((pid) => personById(state, pid).name).join('、')}`,
    '凭证一次性，核销即失效；凭证（二维码）本身不证明亲属关系，柜台仍须核对实际领回人',
    '持凭证到柜台可免于现场双审的复核排队',
  ]);
  return undefined;
}

function hRevokeVoucher(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'RevokeVoucher' }>,
  R: ReceiptSink,
): string | undefined {
  const v = state.vouchers.find((x) => x.id === cmd.voucherId);
  if (!v) return '凭证不存在';
  if (v.status !== 'issued') return `凭证当前状态（${VOUCHER_STATUS_LABEL[v.status]}）不能吊销`;
  v.status = 'revoked';
  v.revokedAt = state.virtualNow;
  v.revokeReason = cmd.reason.trim() || '吊销';
  R('voucher_revoked', `凭证已吊销：${v.code}（${v.revokeReason}）`, ['吊销后该凭证码不能再用于交接']);
  return undefined;
}

function hReissueVoucher(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'ReissueVoucher' }>,
  R: ReceiptSink,
): string | undefined {
  const old = state.vouchers.find((x) => x.id === cmd.voucherId);
  if (!old) return '凭证不存在';
  if (old.status !== 'issued' && old.status !== 'revoked')
    return `凭证当前状态（${VOUCHER_STATUS_LABEL[old.status]}）不能补发`;
  const auth = authById(state, old.authorizationId);
  if (auth.status !== 'active') return `授权当前状态（${AUTH_STATUS_LABEL[auth.status]}）不能补发凭证`;
  const lines: string[] = [];
  if (old.status === 'issued') {
    // 遗失补发：同事务内先吊销旧凭证，再签发新凭证
    old.status = 'revoked';
    old.revokedAt = state.virtualNow;
    old.revokeReason = cmd.reason.trim() || '遗失';
    lines.push(`旧凭证 ${old.code} 已在同一事务内吊销（${old.revokeReason}），不能再用于交接`);
  }
  if (activeVoucherOf(state, auth.id)) return '该授权已存在有效凭证，不能生成两个可用副本';
  const v: HandoverVoucher = {
    id: uid(),
    authorizationId: auth.id,
    code: genVoucherCode(state),
    status: 'issued',
    issuedAt: state.virtualNow,
    reissueOf: old.id,
  };
  state.vouchers.push(v);
  R('voucher_reissued', `凭证遗失补发：新凭证 ${v.code}（领回人：${auth.claimantName}）`, [
    ...lines,
    '任何时刻同一授权最多一个有效凭证，不会同时存在两个可用副本',
  ]);
  return undefined;
}

/** 交接前的人员校验：在照护名单、在授权范围内、无有效交接结果（并发重核） */
function checkPersonsForHandover(
  state: ShelterState,
  auth: ClaimAuthorization,
  personIds: string[],
): string | undefined {
  if (!personIds.length) return '请选择本次交接的人员';
  for (const pid of personIds) {
    const p = personById(state, pid);
    if (!auth.scope.includes(pid))
      return `人员「${p.name}」不在已批准的领回范围内，两路执行都只能交接已批准的人员`;
    if (p.status === 'handed_over') return `人员「${p.name}」已完成交接，每个待团聚人员只允许一个有效交接结果`;
    if (p.status === 'incident') return `人员「${p.name}」处于事故处理中，须待人工事故处理结束`;
    if (effectiveHandoverOf(state, pid))
      return `人员「${p.name}」已存在有效交接记录（并发冲突），每个待团聚人员只允许一个有效交接结果`;
  }
  return undefined;
}

function doHandover(
  state: ShelterState,
  R: ReceiptSink,
  opts: {
    auth: ClaimAuthorization;
    personIds: string[];
    claimantName: string;
    method: HandoverRecord['method'];
    staffIds: string[];
    voucherId?: string;
    dualSessionId?: string;
  },
): HandoverRecord {
  const h: HandoverRecord = {
    id: uid(),
    authorizationId: opts.auth.id,
    method: opts.method,
    personIds: [...opts.personIds],
    claimantName: opts.claimantName,
    staffIds: [...opts.staffIds],
    voucherId: opts.voucherId,
    dualSessionId: opts.dualSessionId,
    at: state.virtualNow,
    status: 'completed',
  };
  state.handovers.push(h);
  for (const pid of opts.personIds) {
    const p = personById(state, pid);
    p.status = 'handed_over';
  }
  return h;
}

function hRedeemVoucher(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'RedeemVoucher' }>,
  R: ReceiptSink,
): string | undefined {
  const v = voucherByCode(state, cmd.voucherCode);
  if (!v) return '凭证码不存在，请核对后重试';
  if (v.status === 'redeemed') return `凭证 ${v.code} 已核销（一次性凭证不能重复使用）`;
  if (v.status === 'revoked') return `凭证 ${v.code} 已被吊销（${v.revokeReason ?? '遗失/作废'}），不能用于交接`;
  if (v.status === 'superseded') return `凭证 ${v.code} 已因授权更正/撤销而失效，不能用于交接`;
  const auth = authById(state, v.authorizationId);
  if (auth.status !== 'active') return `授权当前状态（${AUTH_STATUS_LABEL[auth.status]}），凭证不可核销`;
  if (!state.staff.some((s) => s.id === cmd.staffId)) return '工作人员身份无效';
  const claimant = cmd.claimantName.trim();
  if (!claimant) return '请填写现场核对的实际领回人姓名';
  if (claimant !== auth.claimantName)
    return `领回人核对不符：已批准领回人为「${auth.claimantName}」，现场核对为「${claimant}」；凭证本身不证明亲属关系，已拒绝交接`;
  const personIds = [...new Set(cmd.personIds)];
  const err = checkPersonsForHandover(state, auth, personIds);
  if (err) return err;
  v.status = 'redeemed';
  v.redeemedAt = state.virtualNow;
  doHandover(state, R, {
    auth,
    personIds,
    claimantName: claimant,
    method: 'voucher',
    staffIds: [cmd.staffId],
    voucherId: v.id,
  });
  const names = personIds.map((pid) => personById(state, pid).name).join('、');
  const remaining = auth.scope.filter((pid) => personById(state, pid).status === 'in_care');
  R('handover_completed', `交接完成（凭证核销）：${names} 已由 ${claimant} 领回`, [
    `凭证 ${v.code} 已核销失效；经办工作人员：${staffName(state, cmd.staffId)}`,
    '已交接人员从现场照护名单移出；同行家庭其他成员的入住状态不受影响',
    remaining.length
      ? `授权范围内仍有未交接人员（${remaining.map((pid) => personById(state, pid).name).join('、')}）留在照护名单，可继续通过有效授权办理`
      : '授权范围内人员已全部交接',
  ]);
  return undefined;
}

function hStartDualReview(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'StartDualReview' }>,
  R: ReceiptSink,
): string | undefined {
  const auth = authById(state, cmd.authorizationId);
  if (auth.status !== 'active') return `授权当前状态（${AUTH_STATUS_LABEL[auth.status]}）不能发起双审`;
  if (!state.staff.some((s) => s.id === cmd.staffId)) return '工作人员身份无效';
  const claimant = cmd.claimantName.trim();
  if (!claimant) return '请填写现场核对的实际领回人姓名';
  if (claimant !== auth.claimantName)
    return `领回人核对不符：已批准领回人为「${auth.claimantName}」，现场核对为「${claimant}」`;
  const personIds = [...new Set(cmd.personIds)];
  const err = checkPersonsForHandover(state, auth, personIds);
  if (err) return err;
  if (waitingSessionOf(state, auth.id))
    return '该授权已有等待第二复核人的双审会话，请勿重复发起';
  const s: DualReviewSession = {
    id: uid(),
    authorizationId: auth.id,
    personIds,
    claimantName: claimant,
    initiatedBy: cmd.staffId,
    initiatedAt: state.virtualNow,
    status: 'waiting_second',
  };
  state.dualSessions.push(s);
  const names = personIds.map((pid) => personById(state, pid).name).join('、');
  R('dual_review_started', `现场双审已发起：${claimant} 领回 ${names}`, [
    `第一复核人 ${staffName(state, cmd.staffId)} 已确认（${fmtTime(s.initiatedAt)}）`,
    '等待第二名工作人员各自独立复核；不能由同一人切换角色代签',
    '双审路径不签发可转交的凭证',
  ]);
  return undefined;
}

function hConfirmDualReview(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'ConfirmDualReview' }>,
  R: ReceiptSink,
): string | undefined {
  const s = state.dualSessions.find((x) => x.id === cmd.sessionId);
  if (!s) return '双审会话不存在';
  if (s.status !== 'waiting_second') return '该双审会话已结束';
  if (!state.staff.some((x) => x.id === cmd.staffId)) return '工作人员身份无效';
  if (cmd.staffId === s.initiatedBy)
    return `第二复核人必须与第一复核人（${staffName(state, s.initiatedBy)}）不同，不能由同一人切换角色代签`;
  const auth = authById(state, s.authorizationId);
  if (!cmd.approve) {
    s.status = 'cancelled';
    R('dual_review_rejected', `现场双审未通过：${s.claimantName} 领回申请被第二复核人退回`, [
      `第一复核人：${staffName(state, s.initiatedBy)}；第二复核人：${staffName(state, cmd.staffId)}`,
      '人员仍在照护名单，可补充材料后重新办理',
    ]);
    return undefined;
  }
  if (auth.status !== 'active') return `授权当前状态（${AUTH_STATUS_LABEL[auth.status]}），无法完成交接`;
  // 并发重核：第二人确认时，人员可能已被另一柜台（凭证或另一双审）交接
  const err = checkPersonsForHandover(state, auth, s.personIds);
  if (err) {
    s.status = 'cancelled';
    R('dual_review_conflict', `双审确认冲突：${s.claimantName} 的领回会话已取消`, [
      err,
      '两个柜台并发确认同一人员时，只有一方能完成交接',
    ]);
    return err;
  }
  s.status = 'completed';
  s.secondBy = cmd.staffId;
  s.completedAt = state.virtualNow;
  const h = doHandover(state, R, {
    auth,
    personIds: s.personIds,
    claimantName: s.claimantName,
    method: 'dual_review',
    staffIds: [s.initiatedBy, cmd.staffId],
    dualSessionId: s.id,
  });
  s.handoverId = h.id;
  const names = s.personIds.map((pid) => personById(state, pid).name).join('、');
  R('handover_completed', `交接完成（现场双审）：${names} 已由 ${s.claimantName} 领回`, [
    `第一复核人：${staffName(state, s.initiatedBy)}；第二复核人：${staffName(state, cmd.staffId)}（两人各自独立确认）`,
    '已交接人员从现场照护名单移出；同行家庭其他成员的入住状态不受影响',
  ]);
  return undefined;
}

function hMarkHandoverError(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'MarkHandoverError' }>,
  R: ReceiptSink,
): string | undefined {
  const h = state.handovers.find((x) => x.id === cmd.handoverId);
  if (!h) return '交接记录不存在';
  if (h.status !== 'completed' && h.status !== 'confirmed')
    return `交接记录当前状态（${HANDOVER_STATUS_LABEL[h.status]}）不能标记错误交接`;
  if (!cmd.reason.trim()) return '请填写错误交接原因';
  h.status = 'disputed';
  const inc: Incident = {
    id: uid(),
    handoverId: h.id,
    reason: cmd.reason.trim(),
    status: 'open',
    createdAt: state.virtualNow,
  };
  state.incidents.push(inc);
  h.incidentId = inc.id;
  for (const pid of h.personIds) {
    const p = personById(state, pid);
    p.status = 'incident';
  }
  const names = h.personIds.map((pid) => personById(state, pid).name).join('、');
  R('handover_disputed', `错误交接已登记，进入人工事故处理：${names}`, [
    `原因：${cmd.reason.trim()}`,
    '人员暂列「事故处理中」，不在照护名单也不可再被领回；须人工事故处理决定后续',
  ]);
  return undefined;
}

function hResolveIncident(
  state: ShelterState,
  cmd: Extract<ReuniteCommand, { type: 'ResolveIncident' }>,
  R: ReceiptSink,
): string | undefined {
  const inc = state.incidents.find((x) => x.id === cmd.incidentId);
  if (!inc) return '事故记录不存在';
  if (inc.status !== 'open') return '该事故已处理完毕';
  const h = state.handovers.find((x) => x.id === inc.handoverId);
  if (!h) return '关联交接记录不存在';
  inc.status = 'resolved';
  inc.resolution = cmd.resolution;
  inc.resolvedAt = state.virtualNow;
  inc.resolveNote = cmd.note.trim() || undefined;
  const names = h.personIds.map((pid) => personById(state, pid).name).join('、');
  if (cmd.resolution === 'returned_to_care') {
    h.status = 'reversed';
    for (const pid of h.personIds) personById(state, pid).status = 'in_care';
    R('incident_resolved', `事故处理完成：${names} 已寻回并恢复照护`, [
      cmd.note.trim() ? `处理说明：${cmd.note.trim()}` : '（无说明）',
      '人员已回到现场照护名单，可重新走人工核验与授权交接流程',
    ]);
  } else {
    h.status = 'confirmed';
    for (const pid of h.personIds) personById(state, pid).status = 'handed_over';
    R('incident_resolved', `事故处理完成：${names} 的交接经人工复核确认无误`, [
      cmd.note.trim() ? `处理说明：${cmd.note.trim()}` : '（无说明）',
      '人员保持已交接状态，不在照护名单',
    ]);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 团聚交接不变量
// ---------------------------------------------------------------------------

export function reuniteInvariants(state: ShelterState): InvariantResult[] {
  const results: InvariantResult[] = [];

  // 1. 每个待团聚人员最多一个有效交接结果
  const dupBad: string[] = [];
  for (const p of state.persons) {
    const n = state.handovers.filter((h) => h.personIds.includes(p.id) && h.status !== 'reversed').length;
    if (n > 1) dupBad.push(`${p.name}:有效交接记录=${n}`);
  }
  results.push({
    name: '人员唯一交接结果',
    ok: dupBad.length === 0,
    detail: dupBad.join('；') || '每个待团聚人员最多一条有效交接记录（并发确认必有一方冲突）',
  });

  // 2. 照护名单口径一致
  const careBad: string[] = [];
  for (const p of state.persons) {
    const h = effectiveHandoverOf(state, p.id);
    if (p.status === 'in_care' && h) careBad.push(`${p.name}:在照护名单却已有交接记录`);
    if (p.status === 'handed_over' && !h) careBad.push(`${p.name}:已交接却无交接记录`);
    if (p.status === 'incident' && (!h || h.status !== 'disputed')) careBad.push(`${p.name}:事故状态与交接记录不一致`);
  }
  results.push({
    name: '照护名单与交接记录一致',
    ok: careBad.length === 0,
    detail: careBad.join('；') || '已交接人员移出照护名单，未交接者仍有人照护',
  });

  // 3. 同一授权最多一个有效凭证
  const vBad: string[] = [];
  for (const a of state.authorizations) {
    const n = state.vouchers.filter((v) => v.authorizationId === a.id && v.status === 'issued').length;
    if (n > 1) vBad.push(`${a.claimantName}的授权:有效凭证=${n}`);
  }
  results.push({
    name: '凭证唯一有效',
    ok: vBad.length === 0,
    detail: vBad.join('；') || '同一授权最多一个有效凭证，补发不会产生两个可用副本',
  });

  // 4. 非有效授权下不存在有效凭证或等待中的双审
  const aBad: string[] = [];
  for (const a of state.authorizations.filter((x) => x.status !== 'active')) {
    if (state.vouchers.some((v) => v.authorizationId === a.id && v.status === 'issued'))
      aBad.push(`${a.claimantName}:授权已${AUTH_STATUS_LABEL[a.status]}但仍有有效凭证`);
    if (waitingSessionOf(state, a.id)) aBad.push(`${a.claimantName}:授权已${AUTH_STATUS_LABEL[a.status]}但仍有等待中的双审`);
  }
  results.push({
    name: '授权失效即不可执行',
    ok: aBad.length === 0,
    detail: aBad.join('；') || '授权更正/撤销后，旧凭证立即失效、等待中的双审取消',
  });

  // 5. 双审两人不同
  const dBad = state.dualSessions
    .filter((s) => s.status === 'completed' && s.secondBy === s.initiatedBy)
    .map((s) => `${s.claimantName}:两名复核人为同一人`);
  results.push({
    name: '双审两人各自确认',
    ok: dBad.length === 0,
    detail: dBad.join('；') || '完成的双审均由两名不同工作人员各自确认',
  });

  // 6. 交接均在已批准范围内
  const sBad: string[] = [];
  for (const h of state.handovers.filter((x) => x.status !== 'reversed')) {
    const a = state.authorizations.find((x) => x.id === h.authorizationId);
    if (!a) {
      sBad.push(`交接记录 ${h.id}:授权不存在`);
      continue;
    }
    for (const pid of h.personIds) {
      if (!a.scope.includes(pid)) sBad.push(`${personById(state, pid).name}:交接超出已批准范围`);
    }
  }
  results.push({
    name: '交接不超出已批准范围',
    ok: sBad.length === 0,
    detail: sBad.join('；') || '所有交接记录的人员均在对应授权的可领回范围内',
  });

  return results;
}

/** 双审等待时长展示（虚拟时钟） */
export function waitingMinutes(state: ShelterState, session: DualReviewSession): number {
  return Math.max(0, Math.floor((state.virtualNow - session.initiatedAt) / 60_000));
}
