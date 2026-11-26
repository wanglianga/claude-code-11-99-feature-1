/** 领域模型类型定义：避难所入住与返所工作台 */

/** 操作角色：接待员 / 楼层值班员 / 床位管理员 / 团聚审核员 / 交接柜台工作人员 */
export type Role = 'receptionist' | 'duty' | 'bed_manager' | 'reviewer' | 'counter';

/** 家庭当前状态（唯一位置口径） */
export type FamilyStatus =
  | 'registered' // 已登记，待安置（无床位）
  | 'draft' // 已有分房草稿（草稿不占床位）
  | 'confirming' // 入住确认中（已预占，尚未计入实际在场）
  | 'checked_in' // 在场在住
  | 'temp_leave' // 暂离在外（持有有效返所承诺）
  | 'checked_out'; // 已退住

export type RoomStatus = 'open' | 'closed';

export type AssignmentStatus =
  | 'draft_open' // 草稿有效
  | 'draft_stale' // 草稿失效（保留输入与冲突原因）
  | 'draft_cancelled'
  | 'confirming' // 入住确认中
  | 'active' // 正式入住
  | 'ended';

export type PromiseStatus =
  | 'active' // 有效返所承诺
  | 'fulfilled' // 已兑现（家庭已返所）
  | 'expired_contact' // 到期未归，联系核实中（不自动退住）
  | 'cancelled'; // 已取消（核实退住，返所权结束）

/** 床位保护策略：原房原床保留 / 容量保护（事先同意返所换房） */
export type ProtectionStrategy = 'keep_room' | 'capacity';

export interface Room {
  id: string;
  name: string;
  capacity: number;
  accessible: boolean;
  status: RoomStatus;
  closedReason?: string;
}

export interface Family {
  id: string;
  name: string;
  size: number;
  needsAccessible: boolean;
  /** 是否同意与其他家庭共房 */
  coRoomConsent: boolean;
  /** 是否事先同意返所时换房（容量保护策略的前提） */
  consentRoomChange: boolean;
  status: FamilyStatus;
  /** 在场/确认中时所在房间 */
  currentRoomId?: string;
}

export interface Assignment {
  id: string;
  familyId: string;
  roomId: string;
  beds: number;
  kind: 'draft' | 'checkin';
  status: AssignmentStatus;
  createdAt: number;
  confirmedAt?: number;
  endedAt?: number;
  endReason?: string;
  /** 失效草稿的冲突说明（输入保留） */
  conflictReason?: string;
}

/** 返所承诺：暂离家庭的床位权利 */
export interface ReturnPromise {
  id: string;
  familyId: string;
  strategy: ProtectionStrategy;
  /** 保护床位所在房间（keep_room=原房；capacity=保护房） */
  roomId: string;
  /** 暂离前所在房间（用于返所换房说明） */
  originRoomId: string;
  beds: number;
  expectedReturnAt: number;
  status: PromiseStatus;
  createdAt: number;
  fulfilledAt?: number;
  cancelledAt?: number;
}

/** 承诺到期未归产生的联系核实任务（不自动退住） */
export interface ContactTask {
  id: string;
  familyId: string;
  promiseId: string;
  createdAt: number;
  status: 'open' | 'resolved';
  resolution?: string;
  resolvedAt?: number;
  notes: string[];
}

/** 操作回执（可推进工作流程） */
export interface Receipt {
  seq: number;
  id: string;
  at: number;
  kind: string;
  actor: string;
  summary: string;
  lines: string[];
  /** 异步确认类回执：已提交、待完成 */
  pending?: boolean;
  /** 重复提交被幂等忽略时，指向原回执 */
  duplicateOf?: string;
}

/** 本地模拟适配器的异步确认单 */
export interface PendingConfirmation {
  id: string;
  kind: 'checkin' | 'checkout';
  familyId: string;
  assignmentId?: string;
  submittedAtReal: number;
  resolveAtReal: number;
  atVirtual: number;
  actor: Role;
}

export interface CommandLogEntry {
  commandId: string;
  at: number;
  ok: boolean;
  summary: string;
  receiptIds: string[];
}

// ---------------------------------------------------------------------------
// 失散家庭团聚 · 受控交接
// ---------------------------------------------------------------------------

/** 待团聚人员（失散人员照护名单）状态 */
export type PersonStatus =
  | 'in_care' // 现场照护中
  | 'handed_over' // 已完成交接（移出照护名单）
  | 'incident'; // 交接事故处理中（既不在照护名单，也不可再被领回）

/** 待团聚人员：登记在照护名单中的失散人员，可关联同行家庭（不影响家庭入住状态） */
export interface ReunitePerson {
  id: string;
  /** 接待编号：公开寻找列表中唯一对外标识 */
  receptionNo: string;
  name: string;
  age: number;
  /** 同行家庭（该人员的交接不改变家庭其他成员的入住状态） */
  familyId?: string;
  note?: string;
  status: PersonStatus;
  registeredAt: number;
}

/** 寻找申请状态：待审核 / 待补材料 / 证据冲突 / 已核准 */
export type RequestStatus = 'pending' | 'need_more' | 'conflict' | 'approved';

/** 寻找申请：来访者登记寻找失散家人，材料均为虚构示例 */
export interface SearchRequest {
  id: string;
  /** 申请编号 */
  reqNo: string;
  claimantName: string;
  /** 虚构证件号 */
  claimantIdNo: string;
  /** 声称关系 */
  relation: string;
  targetName: string;
  targetAge: number;
  /** 现场提交的材料清单（虚构） */
  materials: string[];
  status: RequestStatus;
  /** 审核备注（补材料要求 / 冲突说明） */
  reviewNote?: string;
  createdAt: number;
  reviewedAt?: number;
}

export type AuthStatus =
  | 'active' // 有效
  | 'revoked' // 已撤销
  | 'superseded'; // 已被更正后的新授权取代

/** 领回授权：审核员对照现场材料人工确认关系后签发，明确可领回人员范围 */
export interface ClaimAuthorization {
  id: string;
  requestId: string;
  /** 更正产生新版本，版本号递增 */
  version: number;
  claimantName: string;
  claimantIdNo: string;
  relation: string;
  /** 可领回人员范围（人工确认，系统不自动认定） */
  scope: string[];
  status: AuthStatus;
  createdAt: number;
  revokedAt?: number;
  revokeReason?: string;
  /** 更正：指向取代本授权的新授权 */
  supersededBy?: string;
  /** 更正：本授权取代的旧授权 */
  correctionOf?: string;
  correctionReason?: string;
}

export type VoucherStatus =
  | 'issued' // 已签发，有效
  | 'redeemed' // 已核销（一次性）
  | 'revoked' // 已吊销（遗失等）
  | 'superseded'; // 已失效（授权更正/撤销）

/** 一次性交接凭证：预先签发，核销即失效；同一授权最多一个有效凭证 */
export interface HandoverVoucher {
  id: string;
  authorizationId: string;
  /** 一次性凭证码（凭证本身不证明亲属关系） */
  code: string;
  status: VoucherStatus;
  issuedAt: number;
  redeemedAt?: number;
  revokedAt?: number;
  revokeReason?: string;
  /** 补发：本凭证取代的旧凭证 */
  reissueOf?: string;
}

export type HandoverMethod = 'voucher' | 'dual_review';

export type HandoverStatus =
  | 'completed' // 已完成
  | 'disputed' // 被标记为错误交接，事故处理中
  | 'confirmed' // 事故处理后确认交接无误
  | 'reversed'; // 事故处理后撤销（人员回到照护名单）

/** 交接记录：柜台记录的实际交接结果 */
export interface HandoverRecord {
  id: string;
  authorizationId: string;
  method: HandoverMethod;
  personIds: string[];
  /** 柜台现场核对的实际领回人 */
  claimantName: string;
  /** 参与确认的工作人员（双审为两人） */
  staffIds: string[];
  voucherId?: string;
  dualSessionId?: string;
  at: number;
  status: HandoverStatus;
  incidentId?: string;
}

/** 现场双审会话：两名工作人员各自确认，不能同一人代签 */
export interface DualReviewSession {
  id: string;
  authorizationId: string;
  personIds: string[];
  claimantName: string;
  /** 第一复核人（工作人员 id） */
  initiatedBy: string;
  initiatedAt: number;
  status: 'waiting_second' | 'completed' | 'cancelled';
  /** 第二复核人（必须与第一复核人不同） */
  secondBy?: string;
  completedAt?: number;
  handoverId?: string;
}

/** 交接事故：错误交接进入人工事故处理 */
export interface Incident {
  id: string;
  handoverId: string;
  reason: string;
  status: 'open' | 'resolved';
  createdAt: number;
  resolution?: 'returned_to_care' | 'confirm_handover';
  resolvedAt?: number;
  resolveNote?: string;
}

/** 交接柜台工作人员（双审需两名不同工作人员各自确认） */
export interface StaffMember {
  id: string;
  name: string;
}

export interface InvariantResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface ShelterState {
  version: number;
  /** 演示用虚拟时钟（业务时间，如承诺到期的判定依据） */
  virtualNow: number;
  rooms: Room[];
  families: Family[];
  assignments: Assignment[];
  promises: ReturnPromise[];
  contactTasks: ContactTask[];
  receipts: Receipt[];
  pending: PendingConfirmation[];
  commandLog: CommandLogEntry[];
  seqCounter: number;
  /** 失散家庭团聚 · 受控交接 */
  persons: ReunitePerson[];
  requests: SearchRequest[];
  authorizations: ClaimAuthorization[];
  vouchers: HandoverVoucher[];
  handovers: HandoverRecord[];
  dualSessions: DualReviewSession[];
  incidents: Incident[];
  staff: StaffMember[];
}

export type Command =
  | { type: 'RegisterFamily'; commandId: string; input: { name: string; size: number; needsAccessible: boolean; coRoomConsent: boolean; consentRoomChange: boolean } }
  | { type: 'CreateDraft'; commandId: string; familyId: string; roomId: string }
  | { type: 'CancelDraft'; commandId: string; assignmentId: string }
  | { type: 'SubmitCheckIn'; commandId: string; assignmentId: string }
  | { type: 'RegisterLeave'; commandId: string; familyId: string; strategy: ProtectionStrategy; protectionRoomId?: string; expectedReturnAt: number }
  | { type: 'ConfirmReturn'; commandId: string; familyId: string }
  | { type: 'ExtendPromise'; commandId: string; familyId: string; newExpectedReturnAt: number }
  | { type: 'SubmitCheckout'; commandId: string; familyId: string }
  | { type: 'AddTaskNote'; commandId: string; taskId: string; note: string }
  | { type: 'CloseRoom'; commandId: string; roomId: string; reason: string }
  | { type: 'ReopenRoom'; commandId: string; roomId: string }
  | { type: 'AdvanceClock'; commandId: string; toVirtual: number }
  | { type: 'ResetDemo'; commandId: string }
  | { type: 'FinalizeDue'; commandId: string }
  // ---- 失散家庭团聚 · 受控交接 ----
  /** 接待员登记待团聚人员 */
  | { type: 'RegisterPerson'; commandId: string; input: { name: string; age: number; familyId?: string; note?: string } }
  /** 接待员登记寻找申请 */
  | {
      type: 'RegisterRequest';
      commandId: string;
      input: { claimantName: string; claimantIdNo: string; relation: string; targetName: string; targetAge: number; materials: string[] };
    }
  /** 审核员人工核验：核准（指定可领回范围）/ 要求补材料 / 标记证据冲突 */
  | {
      type: 'ReviewRequest';
      commandId: string;
      requestId: string;
      decision: 'approve' | 'need_more' | 'conflict';
      personIds?: string[];
      note?: string;
    }
  /** 审核员更正领回范围：旧授权与旧凭证立即失效，生成新版本授权 */
  | { type: 'CorrectAuthorization'; commandId: string; authorizationId: string; personIds: string[]; reason: string }
  /** 审核员撤销授权：未交接者仍有人照护，已交接者不受影响 */
  | { type: 'RevokeAuthorization'; commandId: string; authorizationId: string; reason: string }
  /** 审核员签发一次性交接凭证（同一授权最多一个有效凭证） */
  | { type: 'IssueVoucher'; commandId: string; authorizationId: string }
  /** 审核员吊销凭证（遗失等） */
  | { type: 'RevokeVoucher'; commandId: string; voucherId: string; reason: string }
  /** 审核员遗失补发：同事务内吊销旧凭证并签发新凭证，不会同时存在两个可用副本 */
  | { type: 'ReissueVoucher'; commandId: string; voucherId: string; reason: string }
  /** 柜台：凭证核销交接（核对实际领回人，凭证一次性） */
  | { type: 'RedeemVoucher'; commandId: string; voucherCode: string; personIds: string[]; claimantName: string; staffId: string }
  /** 柜台：发起现场双审（第一复核人确认） */
  | { type: 'StartDualReview'; commandId: string; authorizationId: string; personIds: string[]; claimantName: string; staffId: string }
  /** 柜台：第二复核人确认（必须与第一复核人不同）；approve=false 表示复核不通过 */
  | { type: 'ConfirmDualReview'; commandId: string; sessionId: string; staffId: string; approve: boolean }
  /** 柜台/审核员：标记错误交接 → 进入人工事故处理 */
  | { type: 'MarkHandoverError'; commandId: string; handoverId: string; reason: string }
  /** 审核员：事故处理（人员寻回恢复照护 / 确认交接无误） */
  | { type: 'ResolveIncident'; commandId: string; incidentId: string; resolution: 'returned_to_care' | 'confirm_handover'; note: string };

export interface CmdCtx {
  role: Role;
  realNow: number;
}

export interface CmdOutcome {
  state: ShelterState;
  receipts: Receipt[];
  error?: string;
  /** 是否产生了需要持久化/广播的变化 */
  changed: boolean;
}
