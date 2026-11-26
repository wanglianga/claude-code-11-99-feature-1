import { useEffect, useMemo, useState } from 'react';
import { FAMILY_STATUS_LABEL } from '../engine/engine';
import { fmtDateTime, fmtTime } from '../engine/format';
import {
  AUTH_STATUS_LABEL,
  HANDOVER_STATUS_LABEL,
  PERSON_STATUS_LABEL,
  REQUEST_STATUS_LABEL,
  VOUCHER_STATUS_LABEL,
  activeVoucherOf,
  candidatesFor,
  publicSearchList,
  staffName,
  voucherByCode,
  waitingMinutes,
  waitingSessionOf,
} from '../engine/reunite';
import type {
  ClaimAuthorization,
  Command,
  Role,
  SearchRequest,
  ShelterState,
} from '../engine/types';
import { Badge } from './components';

/**
 * 失散家庭团聚 · 受控交接界面。
 * 软件只呈现候选与已核准授权：不按姓名/年龄/照片相似度自动认定亲属，
 * 也不把「找到候选」显示为「已经团聚」；交接必须经由人工核验后的授权，
 * 由柜台工作人员核对实际领回人并确认。
 */

type Run = (cmd: Command) => Promise<boolean>;

function newCmd<T extends Omit<Command, 'commandId'>>(cmd: T): Command {
  return { ...cmd, commandId: crypto.randomUUID() } as Command;
}

const toneByRequest: Record<SearchRequest['status'], string> = {
  pending: 'orange',
  need_more: 'blue',
  conflict: 'red',
  approved: 'green',
};

// ---------------------------------------------------------------------------
// 主视图
// ---------------------------------------------------------------------------

export function ReuniteView({
  state,
  role,
  staffId,
  run,
}: {
  state: ShelterState;
  role: Role;
  staffId: string;
  run: Run;
}) {
  /** 授权卡片「前往核销」时把凭证码带给柜台面板 */
  const [redeemCode, setRedeemCode] = useState('');
  return (
    <div className="layout">
      <section className="col">
        <h2>照护名单与登记</h2>
        <CareListPanel state={state} />
        <RegisterPersonForm state={state} role={role} run={run} />
        <RegisterRequestForm role={role} run={run} />
      </section>
      <section className="col">
        <h2>寻找申请与人工核验</h2>
        <RequestListPanel state={state} role={role} run={run} />
        <h2>授权与凭证</h2>
        <AuthListPanel state={state} role={role} run={run} onUseCode={setRedeemCode} />
      </section>
      <section className="col">
        <h2>交接柜台</h2>
        <CounterPanel state={state} role={role} staffId={staffId} run={run} code={redeemCode} onCodeChange={setRedeemCode} />
        <HandoverLogPanel state={state} role={role} run={run} />
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 照护名单
// ---------------------------------------------------------------------------

function CareListPanel({ state }: { state: ShelterState }) {
  const inCare = state.persons.filter((p) => p.status === 'in_care');
  const handedOver = state.persons.filter((p) => p.status === 'handed_over');
  const inIncident = state.persons.filter((p) => p.status === 'incident');
  const famOf = (id?: string) => state.families.find((f) => f.id === id);
  const roomOf = (id?: string) => state.rooms.find((r) => r.id === id);
  return (
    <div className="card">
      <div className="panel-title">现场照护名单（{inCare.length}）</div>
      <div className="muted">交接完成后人员从此名单移出；同行家庭其他成员的入住状态不受影响。</div>
      {inCare.length === 0 && <div className="muted">（照护名单为空）</div>}
      {inCare.map((p) => {
        const fam = famOf(p.familyId);
        return (
          <div key={p.id} className="person-row">
            <div>
              <b>{p.name}</b> · {p.age}岁 <span className="muted">接待编号 {p.receptionNo}</span>
            </div>
            <div className="muted">
              {fam
                ? `同行家庭：${fam.name}（${FAMILY_STATUS_LABEL[fam.status]}${fam.currentRoomId ? ` · ${roomOf(fam.currentRoomId)?.name}房` : ''}）`
                : '无同行家庭记录'}
              {p.note ? `　${p.note}` : ''}
            </div>
          </div>
        );
      })}
      {handedOver.length > 0 && (
        <>
          <div className="panel-sub">已交接（{handedOver.length}）</div>
          {handedOver.map((p) => (
            <div key={p.id} className="person-row person-done">
              {p.name} · {p.age}岁 <span className="muted">（{p.receptionNo}）已交接，移出照护名单</span>
            </div>
          ))}
        </>
      )}
      {inIncident.length > 0 && (
        <>
          <div className="panel-sub">事故处理中（{inIncident.length}）</div>
          {inIncident.map((p) => (
            <div key={p.id} className="person-row person-incident">
              {p.name} · {p.age}岁 <span className="muted">（{p.receptionNo}）交接事故处理中，暂不可领回</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 登记：待团聚人员 / 寻找申请
// ---------------------------------------------------------------------------

function RegisterPersonForm({ state, role, run }: { state: ShelterState; role: Role; run: Run }) {
  const [name, setName] = useState('');
  const [age, setAge] = useState(8);
  const [familyId, setFamilyId] = useState('');
  const [note, setNote] = useState('');
  const isReceptionist = role === 'receptionist';
  return (
    <div className="card">
      <div className="panel-title">登记待团聚人员（接待员）</div>
      <div className="form-grid">
        <label>
          姓名
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="如：孙可" />
        </label>
        <label>
          年龄
          <input type="number" min={0} max={120} value={age} onChange={(e) => setAge(Number(e.target.value))} />
        </label>
        <label>
          同行家庭（可选）
          <select value={familyId} onChange={(e) => setFamilyId(e.target.value)}>
            <option value="">（无）</option>
            {state.families.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          备注（可选）
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：由巡逻队送至" />
        </label>
      </div>
      <div className="row-actions">
        <button
          disabled={!isReceptionist || !name.trim()}
          title={isReceptionist ? '' : '需接待员角色'}
          onClick={() => {
            void run(newCmd({ type: 'RegisterPerson', input: { name, age, familyId: familyId || undefined, note: note || undefined } })).then(
              (ok) => {
                if (ok) {
                  setName('');
                  setNote('');
                }
              },
            );
          }}
        >
          登记（进入照护名单）
        </button>
      </div>
    </div>
  );
}

function RegisterRequestForm({ role, run }: { role: Role; run: Run }) {
  const [claimantName, setClaimantName] = useState('');
  const [claimantIdNo, setClaimantIdNo] = useState('');
  const [relation, setRelation] = useState('');
  const [targetName, setTargetName] = useState('');
  const [targetAge, setTargetAge] = useState(8);
  const [materials, setMaterials] = useState('');
  const isReceptionist = role === 'receptionist';
  return (
    <div className="card">
      <div className="panel-title">登记寻找申请（接待员）</div>
      <div className="form-grid">
        <label>
          申请人姓名
          <input value={claimantName} onChange={(e) => setClaimantName(e.target.value)} />
        </label>
        <label>
          证件号（虚构）
          <input value={claimantIdNo} onChange={(e) => setClaimantIdNo(e.target.value)} placeholder="ID-FIC-…" />
        </label>
        <label>
          声称关系
          <input value={relation} onChange={(e) => setRelation(e.target.value)} placeholder="如：父亲" />
        </label>
        <label>
          寻找对象姓名
          <input value={targetName} onChange={(e) => setTargetName(e.target.value)} />
        </label>
        <label>
          寻找对象年龄
          <input type="number" min={0} max={120} value={targetAge} onChange={(e) => setTargetAge(Number(e.target.value))} />
        </label>
        <label>
          提交材料（逗号分隔）
          <input value={materials} onChange={(e) => setMaterials(e.target.value)} placeholder="户口簿复印件, 学校证明" />
        </label>
      </div>
      <div className="row-actions">
        <button
          disabled={!isReceptionist || !claimantName.trim() || !targetName.trim()}
          title={isReceptionist ? '' : '需接待员角色'}
          onClick={() => {
            void run(
              newCmd({
                type: 'RegisterRequest',
                input: {
                  claimantName,
                  claimantIdNo: claimantIdNo || `ID-FIC-${Math.floor(Math.random() * 90000 + 10000)}`,
                  relation: relation || '亲属',
                  targetName,
                  targetAge,
                  materials: materials.split(/[,，]/).map((m) => m.trim()).filter(Boolean),
                },
              }),
            ).then((ok) => {
              if (ok) {
                setClaimantName('');
                setClaimantIdNo('');
                setRelation('');
                setTargetName('');
                setMaterials('');
              }
            });
          }}
        >
          登记申请（进入人工核验队列）
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 寻找申请与人工核验（审核员）
// ---------------------------------------------------------------------------

function RequestListPanel({ state, role, run }: { state: ShelterState; role: Role; run: Run }) {
  const sorted = [...state.requests].sort((a, b) => b.createdAt - a.createdAt);
  return (
    <div>
      {sorted.length === 0 && <div className="card muted">（暂无寻找申请）</div>}
      {sorted.map((r) => (
        <RequestCard key={r.id} state={state} req={r} role={role} run={run} />
      ))}
    </div>
  );
}

function RequestCard({ state, req, role, run }: { state: ShelterState; req: SearchRequest; role: Role; run: Run }) {
  const isReviewer = role === 'reviewer';
  const [selected, setSelected] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const candidates = useMemo(() => candidatesFor(state, req), [state, req]);
  const inCare = state.persons.filter((p) => p.status === 'in_care');
  const candidateIds = new Set(candidates.map((c) => c.id));
  const auth = state.authorizations.find((a) => a.requestId === req.id && a.status !== 'superseded');
  const reviewable = req.status !== 'approved';
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="card">
      <div className="family-head">
        <span className="family-name">
          {req.reqNo}：{req.claimantName}（{req.relation}）寻找「{req.targetName} · {req.targetAge}岁」
        </span>
        <Badge text={REQUEST_STATUS_LABEL[req.status]} tone={toneByRequest[req.status]} />
      </div>
      <div className="muted">
        证件号（虚构）：{req.claimantIdNo}　登记于 {fmtDateTime(req.createdAt)}
      </div>
      <div className="muted">现场材料：{req.materials.length ? req.materials.join('、') : '（无）'}</div>
      {req.reviewNote && <div className="muted">审核备注：{req.reviewNote}</div>}

      {reviewable && (
        <div className="candidate-box">
          <div className="muted">
            候选人员（系统仅按登记姓名列出，<b>不作亲属认定</b>；同名不同人须对照现场材料人工甄别）：
          </div>
          {candidates.length === 0 && <div className="muted">（照护名单中暂无姓名相符者）</div>}
          {candidates.map((p) => (
            <div key={p.id} className="person-row">
              候选：{p.name} · {p.age}岁（{p.receptionNo}）
            </div>
          ))}
          {isReviewer && (
            <>
              <div className="panel-sub">人工核验：勾选确认可领回的人员范围（核准后生成授权）</div>
              {inCare.map((p) => (
                <label key={p.id} className="option">
                  <input type="checkbox" checked={selected.includes(p.id)} onChange={() => toggle(p.id)} />
                  <span>
                    {p.name} · {p.age}岁（{p.receptionNo}）
                    {candidateIds.has(p.id) && <span className="c-present">　候选</span>}
                  </span>
                </label>
              ))}
              <div className="form-grid">
                <label>
                  审核备注（可选）
                  <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="材料核验情况 / 冲突说明" />
                </label>
              </div>
              <div className="row-actions">
                <button
                  disabled={selected.length === 0}
                  title="对照现场材料人工确认关系后核准"
                  onClick={() =>
                    void run(newCmd({ type: 'ReviewRequest', requestId: req.id, decision: 'approve', personIds: selected, note: note || undefined }))
                  }
                >
                  核准并生成授权（{selected.length}人）
                </button>
                <button
                  className="ghost"
                  onClick={() => {
                    const n = window.prompt('需要补充的材料', '请补充户口簿或学校证明');
                    if (n !== null) void run(newCmd({ type: 'ReviewRequest', requestId: req.id, decision: 'need_more', note: n }));
                  }}
                >
                  要求补材料
                </button>
                <button
                  className="ghost"
                  onClick={() => {
                    const n = window.prompt('证据冲突说明', '材料与登记信息矛盾');
                    if (n !== null) void run(newCmd({ type: 'ReviewRequest', requestId: req.id, decision: 'conflict', note: n }));
                  }}
                >
                  标记证据冲突
                </button>
              </div>
            </>
          )}
          {!isReviewer && <div className="muted">（人工核验需团聚审核员角色）</div>}
        </div>
      )}
      {req.status === 'approved' && auth && (
        <div className="muted">
          已核准 → 授权 {auth.id.slice(0, 8)}…（第{auth.version}版，{AUTH_STATUS_LABEL[auth.status]}），可领回范围：
          {auth.scope.map((pid) => state.persons.find((p) => p.id === pid)?.name ?? pid).join('、')}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 授权与凭证（审核员管理）
// ---------------------------------------------------------------------------

function AuthListPanel({
  state,
  role,
  run,
  onUseCode,
}: {
  state: ShelterState;
  role: Role;
  run: Run;
  onUseCode: (code: string) => void;
}) {
  const sorted = [...state.authorizations].sort((a, b) => b.createdAt - a.createdAt || b.version - a.version);
  if (sorted.length === 0) return <div className="card muted">（暂无授权：申请核准后生成）</div>;
  return (
    <div>
      {sorted.map((a) => (
        <AuthCard key={a.id} state={state} auth={a} role={role} run={run} onUseCode={onUseCode} />
      ))}
    </div>
  );
}

function AuthCard({
  state,
  auth,
  role,
  run,
  onUseCode,
}: {
  state: ShelterState;
  auth: ClaimAuthorization;
  role: Role;
  run: Run;
  onUseCode: (code: string) => void;
}) {
  const isReviewer = role === 'reviewer';
  const [correcting, setCorrecting] = useState(false);
  const [selected, setSelected] = useState<string[]>(auth.scope);
  const [reason, setReason] = useState('');
  const voucher = activeVoucherOf(state, auth.id);
  const session = waitingSessionOf(state, auth.id);
  const inCare = state.persons.filter((p) => p.status === 'in_care');
  const personOf = (id: string) => state.persons.find((p) => p.id === id);
  const vouchersOfAuth = state.vouchers.filter((v) => v.authorizationId === auth.id);
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className={`card ${auth.status !== 'active' ? 'auth-inactive' : ''}`}>
      <div className="family-head">
        <span className="family-name">
          {auth.claimantName}（{auth.relation}）· 第{auth.version}版授权
        </span>
        <Badge text={AUTH_STATUS_LABEL[auth.status]} tone={auth.status === 'active' ? 'green' : 'gray'} />
      </div>
      <div className="muted">
        可领回范围：
        {auth.scope.map((pid) => {
          const p = personOf(pid);
          return p ? `${p.name}（${PERSON_STATUS_LABEL[p.status]}）` : pid;
        }).join('、')}
      </div>
      {auth.correctionOf && (
        <div className="muted">更正记录：本授权为更正版（原因：{auth.correctionReason}），旧版已被取代</div>
      )}
      {auth.status === 'revoked' && (
        <div className="muted">撤销于 {auth.revokedAt ? fmtDateTime(auth.revokedAt) : ''}：{auth.revokeReason}</div>
      )}
      {auth.status === 'superseded' && <div className="muted">已被更正后的新授权取代，旧凭证同步失效</div>}

      {auth.status === 'active' && (
        <div className="path-compare">
          <div className="path-row">
            <b>凭证路径：</b>
            {voucher ? (
              <span>
                有效凭证 <code>{voucher.code}</code>，柜台可<b>即时核销</b>（免现场复核排队）
                <button className="mini" onClick={() => onUseCode(voucher.code)}>前往核销</button>
              </span>
            ) : (
              <span>暂无有效凭证{isReviewer ? '，可签发' : ''}</span>
            )}
          </div>
          <div className="path-row">
            <b>双审路径：</b>
            {session ? (
              <span className="c-confirming">
                等待第二复核人，已等待 {waitingMinutes(state, session)} 分钟（第一复核人：{staffName(state, session.initiatedBy)}）
              </span>
            ) : (
              <span>无进行中会话，柜台可随时发起（需两名工作人员各自确认）</span>
            )}
          </div>
        </div>
      )}

      {vouchersOfAuth.length > 0 && (
        <div className="muted">
          凭证记录：
          {vouchersOfAuth.map((v) => (
            <span key={v.id} className="voucher-chip">
              {v.code}·{VOUCHER_STATUS_LABEL[v.status]}
              {v.reissueOf ? '（补发）' : ''}
            </span>
          ))}
        </div>
      )}

      {auth.status === 'active' && isReviewer && (
        <div className="row-actions">
          {!voucher && (
            <button onClick={() => void run(newCmd({ type: 'IssueVoucher', authorizationId: auth.id }))}>签发一次性凭证</button>
          )}
          {voucher && (
            <>
              <button
                className="ghost"
                onClick={() => {
                  const reason = window.prompt('吊销原因', '凭证遗失');
                  if (reason !== null) void run(newCmd({ type: 'RevokeVoucher', voucherId: voucher.id, reason: reason || '吊销' }));
                }}
              >
                吊销凭证
              </button>
              <button
                className="ghost"
                title="同事务内吊销旧凭证并签发新凭证，不会同时存在两个可用副本"
                onClick={() => {
                  const reason = window.prompt('补发原因（旧凭证将立即吊销）', '领回人报失');
                  if (reason !== null) void run(newCmd({ type: 'ReissueVoucher', voucherId: voucher.id, reason: reason || '遗失' }));
                }}
              >
                遗失补发
              </button>
            </>
          )}
          <button className="ghost" onClick={() => setCorrecting((v) => !v)}>
            {correcting ? '收起更正' : '更正领回范围'}
          </button>
          <button
            className="ghost"
            onClick={() => {
              const reason = window.prompt('撤销原因（未交接者仍有人照护，已交接者不受影响）', '申请人家属内部协商变更');
              if (reason !== null) void run(newCmd({ type: 'RevokeAuthorization', authorizationId: auth.id, reason: reason || '撤销' }));
            }}
          >
            撤销授权
          </button>
        </div>
      )}

      {correcting && auth.status === 'active' && isReviewer && (
        <div className="panel-indent">
          <div className="muted">更正后的可领回范围（旧凭证将立即失效，生成第{auth.version + 1}版授权）：</div>
          {inCare.map((p) => (
            <label key={p.id} className="option">
              <input type="checkbox" checked={selected.includes(p.id)} onChange={() => toggle(p.id)} />
              <span>
                {p.name} · {p.age}岁（{p.receptionNo}）
              </span>
            </label>
          ))}
          <div className="form-grid">
            <label>
              更正原因
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：现场确认部分人员由其他亲属接回" />
            </label>
          </div>
          <div className="row-actions">
            <button
              disabled={selected.length === 0 || !reason.trim()}
              onClick={() =>
                void run(newCmd({ type: 'CorrectAuthorization', authorizationId: auth.id, personIds: selected, reason })).then((ok) => {
                  if (ok) setCorrecting(false);
                })
              }
            >
              提交更正（旧凭证立即失效）
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 交接柜台（柜台工作人员）
// ---------------------------------------------------------------------------

function CounterPanel({
  state,
  role,
  staffId,
  run,
  code,
  onCodeChange,
}: {
  state: ShelterState;
  role: Role;
  staffId: string;
  run: Run;
  code: string;
  onCodeChange: (code: string) => void;
}) {
  const isCounter = role === 'counter';
  const staff = state.staff.find((s) => s.id === staffId);
  return (
    <div>
      <div className="card">
        <div className="panel-title">交接柜台</div>
        {isCounter ? (
          <div className="muted">
            当前工作人员：<b>{staff?.name ?? staffId}</b>（右上角可切换；双审须两名不同工作人员各自确认）
          </div>
        ) : (
          <div className="muted">交接操作需「交接柜台」角色；当前为只读查看。</div>
        )}
        <div className="muted">
          两条路径都只执行已批准的人员范围；凭证（二维码）本身不证明亲属关系，交接前必须核对实际领回人。
        </div>
      </div>
      <VoucherRedeemPanel state={state} isCounter={isCounter} staffId={staffId} run={run} code={code} onCodeChange={onCodeChange} />
      <DualReviewPanel state={state} isCounter={isCounter} staffId={staffId} run={run} />
    </div>
  );
}

function VoucherRedeemPanel({
  state,
  isCounter,
  staffId,
  run,
  code,
  onCodeChange,
}: {
  state: ShelterState;
  isCounter: boolean;
  staffId: string;
  run: Run;
  code: string;
  onCodeChange: (code: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [claimant, setClaimant] = useState('');
  const voucher = code.trim() ? voucherByCode(state, code) : undefined;
  const voucherId = voucher?.id;
  // 换一个凭证时清空上次的人员选择与领回人输入
  useEffect(() => {
    setSelected([]);
    setClaimant('');
  }, [voucherId]);
  const auth = voucher ? state.authorizations.find((a) => a.id === voucher.authorizationId) : undefined;
  const usable = voucher?.status === 'issued' && auth?.status === 'active';
  const inCareScope = auth ? auth.scope.filter((pid) => state.persons.find((p) => p.id === pid)?.status === 'in_care') : [];
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="card panel">
      <div className="panel-title">方式一：一次性凭证核销（即时，免复核排队）</div>
      <div className="form-grid">
        <label>
          凭证码
          <input
            value={code}
            onChange={(e) => onCodeChange(e.target.value)}
            placeholder="如 V-8K2N-4Q7X"
            style={{ textTransform: 'uppercase' }}
          />
        </label>
      </div>
      {code.trim() && !voucher && <div className="stale-box">凭证码不存在</div>}
      {voucher && auth && (
        <div className="voucher-preview">
          <div>
            凭证 {voucher.code}：<Badge text={VOUCHER_STATUS_LABEL[voucher.status]} tone={voucher.status === 'issued' ? 'green' : 'red'} />
            {voucher.status !== 'issued' && (
              <span className="muted">
                　{voucher.status === 'revoked' ? `吊销原因：${voucher.revokeReason ?? '—'}` : ''}
                {voucher.status === 'superseded' ? '授权已更正/撤销，凭证失效' : ''}
                {voucher.status === 'redeemed' ? '一次性凭证已使用' : ''}
              </span>
            )}
          </div>
          <div className="muted">
            对应授权：领回人 <b>{auth.claimantName}</b>（{auth.relation}）· 第{auth.version}版 · {AUTH_STATUS_LABEL[auth.status]}
          </div>
          {usable && (
            <>
              <div className="panel-sub">本次交接人员（仅限已批准范围）：</div>
              {inCareScope.length === 0 && <div className="muted">（范围内人员均已交接）</div>}
              {inCareScope.map((pid) => {
                const p = state.persons.find((x) => x.id === pid)!;
                return (
                  <label key={pid} className="option">
                    <input type="checkbox" checked={selected.includes(pid)} onChange={() => toggle(pid)} />
                    <span>
                      {p.name} · {p.age}岁（{p.receptionNo}）
                    </span>
                  </label>
                );
              })}
              <div className="form-grid">
                <label>
                  现场核对的实际领回人姓名
                  <input value={claimant} onChange={(e) => setClaimant(e.target.value)} placeholder={`应为：${auth.claimantName}`} />
                </label>
              </div>
              <div className="row-actions">
                <button
                  disabled={!isCounter || selected.length === 0 || !claimant.trim()}
                  title={isCounter ? '核销凭证并确认交接' : '需交接柜台角色'}
                  onClick={() =>
                    void run(
                      newCmd({ type: 'RedeemVoucher', voucherCode: voucher.code, personIds: selected, claimantName: claimant, staffId }),
                    ).then((ok) => {
                      if (ok) {
                        setSelected([]);
                        setClaimant('');
                        onCodeChange('');
                      }
                    })
                  }
                >
                  核销凭证并确认交接
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function DualReviewPanel({
  state,
  isCounter,
  staffId,
  run,
}: {
  state: ShelterState;
  isCounter: boolean;
  staffId: string;
  run: Run;
}) {
  const activeAuths = state.authorizations.filter(
    (a) => a.status === 'active' && a.scope.some((pid) => state.persons.find((p) => p.id === pid)?.status === 'in_care'),
  );
  const [authId, setAuthId] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [claimant, setClaimant] = useState('');
  const auth = activeAuths.find((a) => a.id === authId);
  const inCareScope = auth ? auth.scope.filter((pid) => state.persons.find((p) => p.id === pid)?.status === 'in_care') : [];
  const waiting = state.dualSessions.filter((s) => s.status === 'waiting_second');
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="card panel">
      <div className="panel-title">方式二：现场双审（无可转交凭证，两名工作人员各自确认）</div>
      <div className="form-grid">
        <label>
          选择授权
          <select
            value={authId}
            onChange={(e) => {
              setAuthId(e.target.value);
              setSelected([]);
              const a = activeAuths.find((x) => x.id === e.target.value);
              setClaimant(a?.claimantName ?? '');
            }}
          >
            <option value="">（请选择）</option>
            {activeAuths.map((a) => (
              <option key={a.id} value={a.id}>
                {a.claimantName}（{a.relation}）· 第{a.version}版
              </option>
            ))}
          </select>
        </label>
      </div>
      {auth && (
        <>
          <div className="panel-sub">本次交接人员（仅限已批准范围）：</div>
          {inCareScope.map((pid) => {
            const p = state.persons.find((x) => x.id === pid)!;
            return (
              <label key={pid} className="option">
                <input type="checkbox" checked={selected.includes(pid)} onChange={() => toggle(pid)} />
                <span>
                  {p.name} · {p.age}岁（{p.receptionNo}）
                </span>
              </label>
            );
          })}
          <div className="form-grid">
            <label>
              现场核对的实际领回人姓名
              <input value={claimant} onChange={(e) => setClaimant(e.target.value)} />
            </label>
          </div>
          <div className="row-actions">
            <button
              disabled={!isCounter || selected.length === 0 || !claimant.trim() || !!waitingSessionOf(state, auth.id)}
              title={
                !isCounter
                  ? '需交接柜台角色'
                  : waitingSessionOf(state, auth.id)
                    ? '该授权已有等待中的双审会话'
                    : '以当前工作人员身份作为第一复核人'
              }
              onClick={() =>
                void run(
                  newCmd({ type: 'StartDualReview', authorizationId: auth.id, personIds: selected, claimantName: claimant, staffId }),
                ).then((ok) => {
                  if (ok) {
                    setSelected([]);
                    setAuthId('');
                    setClaimant('');
                  }
                })
              }
            >
              第一复核人确认并发起双审
            </button>
          </div>
        </>
      )}

      <div className="panel-sub">进行中的双审（{waiting.length}）</div>
      {waiting.length === 0 && <div className="muted">（无等待第二复核人的会话）</div>}
      {waiting.map((s) => {
        const a = state.authorizations.find((x) => x.id === s.authorizationId);
        const names = s.personIds.map((pid) => state.persons.find((p) => p.id === pid)?.name ?? pid).join('、');
        const isInitiator = s.initiatedBy === staffId;
        return (
          <div key={s.id} className="dual-session">
            <div>
              <b>{s.claimantName}</b> 领回 {names}（授权：{a?.claimantName} · 第{a?.version}版）
            </div>
            <div className="muted">
              第一复核人 {staffName(state, s.initiatedBy)} 已于 {fmtTime(s.initiatedAt)} 确认；已等待第二复核人{' '}
              <b>{waitingMinutes(state, s)}</b> 分钟
            </div>
            <div className="row-actions">
              <button
                disabled={!isCounter || isInitiator}
                title={
                  !isCounter ? '需交接柜台角色' : isInitiator ? '第二复核人必须与第一复核人不同，不能同一人代签' : '以当前工作人员身份作为第二复核人确认'
                }
                onClick={() => void run(newCmd({ type: 'ConfirmDualReview', sessionId: s.id, staffId, approve: true }))}
              >
                第二复核人确认交接
              </button>
              <button
                className="ghost"
                disabled={!isCounter || isInitiator}
                title={!isCounter ? '需交接柜台角色' : isInitiator ? '须由另一名工作人员复核' : '复核不通过，取消本次交接'}
                onClick={() => void run(newCmd({ type: 'ConfirmDualReview', sessionId: s.id, staffId, approve: false }))}
              >
                复核不通过
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 交接记录与事故
// ---------------------------------------------------------------------------

function HandoverLogPanel({ state, role, run }: { state: ShelterState; role: Role; run: Run }) {
  const canMarkError = role === 'counter' || role === 'reviewer';
  const isReviewer = role === 'reviewer';
  const handovers = [...state.handovers].sort((a, b) => b.at - a.at);
  const openIncidents = state.incidents.filter((i) => i.status === 'open');
  const resolvedIncidents = state.incidents.filter((i) => i.status === 'resolved');
  const personName = (pid: string) => state.persons.find((p) => p.id === pid)?.name ?? pid;

  return (
    <div>
      <div className="card">
        <div className="panel-title">交接记录（{handovers.length}）</div>
        {handovers.length === 0 && <div className="muted">（暂无交接记录）</div>}
        {handovers.map((h) => {
          const a = state.authorizations.find((x) => x.id === h.authorizationId);
          return (
            <div key={h.id} className="handover-row">
              <div>
                {h.personIds.map(personName).join('、')} 由 <b>{h.claimantName}</b> 领回
                <Badge text={h.method === 'voucher' ? '凭证核销' : '现场双审'} tone={h.method === 'voucher' ? 'blue' : 'purple'} />
                <Badge
                  text={HANDOVER_STATUS_LABEL[h.status]}
                  tone={h.status === 'completed' || h.status === 'confirmed' ? 'green' : h.status === 'disputed' ? 'red' : 'gray'}
                />
              </div>
              <div className="muted">
                {fmtDateTime(h.at)} · 经办：{h.staffIds.map((id) => staffName(state, id)).join('、')}
                {a ? ` · 授权第${a.version}版（${AUTH_STATUS_LABEL[a.status]}）` : ''}
                {h.voucherId ? ` · 凭证 ${state.vouchers.find((v) => v.id === h.voucherId)?.code ?? ''}` : ''}
              </div>
              {(h.status === 'completed' || h.status === 'confirmed') && (
                <div className="row-actions">
                  <button
                    className="ghost"
                    disabled={!canMarkError}
                    title={canMarkError ? '登记错误交接，进入人工事故处理' : '需交接柜台或审核员角色'}
                    onClick={() => {
                      const reason = window.prompt('错误交接原因', '领回人身份存疑');
                      if (reason !== null) void run(newCmd({ type: 'MarkHandoverError', handoverId: h.id, reason: reason || '待核实' }));
                    }}
                  >
                    标记错误交接
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="card">
        <div className="panel-title">事故处理（{openIncidents.length} 待处理）</div>
        {openIncidents.length === 0 && <div className="muted">（无待处理事故）</div>}
        {openIncidents.map((inc) => {
          const h = state.handovers.find((x) => x.id === inc.handoverId);
          if (!h) return null;
          return (
            <div key={inc.id} className="incident-row">
              <div>
                ⚠ {h.personIds.map(personName).join('、')}（领回人：{h.claimantName}）
              </div>
              <div className="muted">
                {fmtDateTime(inc.createdAt)} 登记：{inc.reason}
              </div>
              <div className="muted">人员暂列「事故处理中」，不在照护名单也不可再被领回。</div>
              <div className="row-actions">
                <button
                  disabled={!isReviewer}
                  title={isReviewer ? '人员已寻回，恢复照护（交接记录撤销）' : '需团聚审核员角色'}
                  onClick={() => {
                    const note = window.prompt('处理说明', '核实为误领，人员已寻回');
                    if (note !== null)
                      void run(newCmd({ type: 'ResolveIncident', incidentId: inc.id, resolution: 'returned_to_care', note: note || '已寻回' }));
                  }}
                >
                  人员已寻回·恢复照护
                </button>
                <button
                  className="ghost"
                  disabled={!isReviewer}
                  title={isReviewer ? '经人工复核确认交接无误' : '需团聚审核员角色'}
                  onClick={() => {
                    const note = window.prompt('处理说明', '复核材料齐全，交接无误');
                    if (note !== null)
                      void run(newCmd({ type: 'ResolveIncident', incidentId: inc.id, resolution: 'confirm_handover', note: note || '交接无误' }));
                  }}
                >
                  确认交接无误
                </button>
              </div>
            </div>
          );
        })}
        {resolvedIncidents.length > 0 && (
          <>
            <div className="panel-sub">已处理（{resolvedIncidents.length}）</div>
            {resolvedIncidents.map((inc) => {
              const h = state.handovers.find((x) => x.id === inc.handoverId);
              return (
                <div key={inc.id} className="muted">
                  · {h?.personIds.map(personName).join('、')}：
                  {inc.resolution === 'returned_to_care' ? '已寻回恢复照护' : '确认交接无误'}
                  {inc.resolveNote ? `（${inc.resolveNote}）` : ''}
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 公开寻找列表（脱敏：只显示接待编号与基本特征）
// ---------------------------------------------------------------------------

export function PublicSearchView({ state }: { state: ShelterState }) {
  const list = publicSearchList(state);
  return (
    <div className="public-view">
      <div className="card">
        <div className="panel-title">公开寻找列表（{list.length}）</div>
        <div className="muted">
          本列表面向现场公示，<b>只显示接待编号</b>与基本特征；房间位置与核验材料不予公开。
          列表中「找到候选」<b>不等于已经团聚</b>：认领请至接待台登记寻找申请，经审核员对照现场材料人工核验、
          签发授权后，方可在交接柜台办理交接。
        </div>
      </div>
      <div className="card">
        <table className="public-table">
          <thead>
            <tr>
              <th>接待编号</th>
              <th>姓名</th>
              <th>年龄</th>
            </tr>
          </thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.receptionNo}>
                <td>{p.receptionNo}</td>
                <td>{p.name}</td>
                <td>{p.age}岁</td>
              </tr>
            ))}
            {list.length === 0 && (
              <tr>
                <td colSpan={3} className="muted">
                  （当前无在册寻找信息）
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
