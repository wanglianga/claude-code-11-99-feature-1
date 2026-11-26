import { describe, expect, it } from 'vitest';
import { applyCommand, checkInvariants } from '../engine/engine';
import {
  activeVoucherOf,
  candidatesFor,
  effectiveHandoverOf,
  publicSearchList,
  requestById,
  waitingSessionOf,
} from '../engine/reunite';
import { seedState } from '../engine/seed';
import type { Command, Role, ShelterState } from '../engine/types';

let cid = 0;
const nid = () => `reunite-${++cid}`;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type AnyCmd = DistributiveOmit<Command, 'commandId'> & { commandId?: string };

function run(state: ShelterState, cmd: AnyCmd, role: Role = 'receptionist', realNow = 10_000) {
  const full = { ...cmd, commandId: cmd.commandId ?? nid() } as Command;
  return applyCommand(state, full, { role, realNow });
}

function ok(state: ShelterState, cmd: AnyCmd, role: Role = 'receptionist', realNow = 10_000): ShelterState {
  const out = run(state, cmd, role, realNow);
  if (out.error) throw new Error(`命令意外失败: ${out.error}`);
  return out.state;
}

function fail(state: ShelterState, cmd: AnyCmd, role: Role = 'receptionist', realNow = 10_000): string {
  const out = run(state, cmd, role, realNow);
  if (!out.error) throw new Error('命令意外成功');
  return out.error;
}

function expectInvariantsOk(state: ShelterState) {
  const bad = checkInvariants(state).filter((r) => !r.ok);
  expect(bad.map((b) => `${b.name}: ${b.detail}`)).toEqual([]);
}

const person = (s: ShelterState, id: string) => s.persons.find((p) => p.id === id)!;
const auth = (s: ShelterState, id: string) => s.authorizations.find((a) => a.id === id)!;
const voucherCode = (s: ShelterState, authId: string) => activeVoucherOf(s, authId)!.code;

describe('种子数据：虚构示例覆盖三种申请状态', () => {
  it('已核准 / 待补材料 / 证据冲突各就各位，同名不同人同时在册', () => {
    const s = seedState();
    expect(requestById(s, 'req-li').status).toBe('approved');
    expect(requestById(s, 'req-zhao').status).toBe('approved');
    expect(requestById(s, 'req-wang').status).toBe('need_more');
    expect(requestById(s, 'req-chen').status).toBe('conflict');
    // 同名不同人：两个王浩都在照护名单
    const wanghaos = s.persons.filter((p) => p.name === '王浩' && p.status === 'in_care');
    expect(wanghaos.map((p) => p.age).sort((a, b) => a - b)).toEqual([6, 10]);
    // 李强授权范围包含两名家庭成员；赵敏授权走双审且已等待 35 分钟
    expect(auth(s, 'auth-li').scope).toEqual(['p-xiaoming', 'p-xiaohong']);
    expect(activeVoucherOf(s, 'auth-li')?.code).toBe('V-8K2N-4Q7X');
    expect(activeVoucherOf(s, 'auth-zhao')).toBeUndefined();
    const ds = waitingSessionOf(s, 'auth-zhao')!;
    expect(ds.initiatedBy).toBe('staff-zhang');
    expect(s.virtualNow - ds.initiatedAt).toBe(35 * 60_000);
    expectInvariantsOk(s);
  });

  it('公开寻找列表只暴露接待编号与基本特征，不含房间位置与核验材料', () => {
    const s = seedState();
    const list = publicSearchList(s);
    expect(list).toHaveLength(5);
    for (const item of list) {
      expect(Object.keys(item).sort()).toEqual(['age', 'name', 'receptionNo']);
    }
    // 候选呈现仅按姓名列出，不构成认定
    const cands = candidatesFor(s, requestById(s, 'req-wang'));
    expect(cands.map((p) => p.id).sort()).toEqual(['p-wanghao10', 'p-wanghao6']);
  });
});

describe('登记与人工核验', () => {
  it('接待员登记人员与申请；其他角色无权登记', () => {
    let s = seedState();
    s = ok(s, { type: 'RegisterPerson', input: { name: '孙可', age: 9, familyId: 'fam-wu' } });
    const p = s.persons.find((x) => x.name === '孙可')!;
    expect(p.receptionNo).toBe('P-1006');
    expect(p.status).toBe('in_care');
    s = ok(s, {
      type: 'RegisterRequest',
      input: { claimantName: '孙父', claimantIdNo: 'ID-FIC-20001', relation: '父亲', targetName: '孙可', targetAge: 9, materials: ['户口簿复印件'] },
    });
    expect(s.requests.find((r) => r.claimantName === '孙父')?.status).toBe('pending');
    fail(s, { type: 'RegisterPerson', input: { name: '无权', age: 1 } }, 'reviewer');
    fail(s, { type: 'RegisterRequest', input: { claimantName: 'a', claimantIdNo: 'b', relation: 'c', targetName: 'd', targetAge: 1, materials: [] } }, 'counter');
    expectInvariantsOk(s);
  });

  it('审核员核准生成授权；同名不同人须人工选定正确人员', () => {
    let s = seedState();
    // 王芳寻找「王浩 10岁」：候选有两个王浩，系统不自动认定，审核员人工选定 P-1003
    const errWrong = fail(
      s,
      { type: 'ReviewRequest', requestId: 'req-wang', decision: 'approve', personIds: [] },
      'reviewer',
    );
    expect(errWrong).toContain('须指定可领回人员范围');
    s = ok(s, { type: 'ReviewRequest', requestId: 'req-wang', decision: 'approve', personIds: ['p-wanghao10'] }, 'reviewer');
    const newAuth = s.authorizations.find((a) => a.requestId === 'req-wang')!;
    expect(newAuth.scope).toEqual(['p-wanghao10']);
    // 另一个王浩（6岁）不在任何授权范围内，仍在照护名单
    expect(person(s, 'p-wanghao6').status).toBe('in_care');
    expect(person(s, 'p-wanghao10').status).toBe('in_care'); // 核准 ≠ 交接，仍未被领回
    // 非审核员无权核验
    fail(s, { type: 'ReviewRequest', requestId: 'req-chen', decision: 'conflict' }, 'receptionist');
    expectInvariantsOk(s);
  });

  it('待补材料与证据冲突可记录备注并重新核验', () => {
    let s = seedState();
    s = ok(s, { type: 'ReviewRequest', requestId: 'req-chen', decision: 'need_more', note: '请补充出生证明' }, 'reviewer');
    expect(requestById(s, 'req-chen').status).toBe('need_more');
    expect(requestById(s, 'req-chen').reviewNote).toContain('出生证明');
    expectInvariantsOk(s);
  });
});

describe('凭证路径：一次性凭证的核销与管理', () => {
  it('同一授权包含两名家庭成员但只领回一人，另一人仍在照护名单', () => {
    let s = seedState();
    s = ok(
      s,
      { type: 'RedeemVoucher', voucherCode: 'V-8K2N-4Q7X', personIds: ['p-xiaoming'], claimantName: '李强', staffId: 'staff-zhang' },
      'counter',
    );
    expect(person(s, 'p-xiaoming').status).toBe('handed_over');
    expect(person(s, 'p-xiaohong').status).toBe('in_care'); // 妹妹仍有人照护
    expect(auth(s, 'auth-li').status).toBe('active'); // 授权仍有效，可继续办理妹妹
    expect(s.vouchers.find((v) => v.code === 'V-8K2N-4Q7X')?.status).toBe('redeemed');
    // 一次性凭证不能重复使用
    const err = fail(
      s,
      { type: 'RedeemVoucher', voucherCode: 'V-8K2N-4Q7X', personIds: ['p-xiaohong'], claimantName: '李强', staffId: 'staff-zhang' },
      'counter',
    );
    expect(err).toContain('已核销');
    // 同行家庭其他成员入住状态不受影响
    expect(s.families.find((f) => f.id === 'fam-li')).toMatchObject({ status: 'checked_in', currentRoomId: 'room-A' });
    expectInvariantsOk(s);
  });

  it('领回人核对不符时拒绝交接：凭证本身不证明亲属', () => {
    const s = seedState();
    const err = fail(
      s,
      { type: 'RedeemVoucher', voucherCode: 'V-8K2N-4Q7X', personIds: ['p-xiaoming'], claimantName: '陌生人', staffId: 'staff-zhang' },
      'counter',
    );
    expect(err).toContain('领回人核对不符');
    expect(person(s, 'p-xiaoming').status).toBe('in_care');
  });

  it('交接不能超出已批准范围', () => {
    const s = seedState();
    const err = fail(
      s,
      { type: 'RedeemVoucher', voucherCode: 'V-8K2N-4Q7X', personIds: ['p-zhaoting'], claimantName: '李强', staffId: 'staff-zhang' },
      'counter',
    );
    expect(err).toContain('不在已批准的领回范围内');
  });

  it('同一授权最多一个有效凭证；遗失补发后旧码立即不可用', () => {
    let s = seedState();
    // 已有有效凭证，不能再签发第二个可用副本
    const errDup = fail(s, { type: 'IssueVoucher', authorizationId: 'auth-li' }, 'reviewer');
    expect(errDup).toContain('最多一个有效凭证');
    // 遗失补发：同事务内吊销旧凭证 + 签发新凭证
    const old = s.vouchers.find((v) => v.code === 'V-8K2N-4Q7X')!;
    s = ok(s, { type: 'ReissueVoucher', voucherId: old.id, reason: '领回人报失' }, 'reviewer');
    expect(s.vouchers.find((v) => v.id === old.id)?.status).toBe('revoked');
    const newCode = voucherCode(s, 'auth-li');
    expect(newCode).not.toBe('V-8K2N-4Q7X');
    expect(s.vouchers.filter((v) => v.authorizationId === 'auth-li' && v.status === 'issued')).toHaveLength(1);
    // 旧券重现：用旧码核销被拒绝
    const errOld = fail(
      s,
      { type: 'RedeemVoucher', voucherCode: 'V-8K2N-4Q7X', personIds: ['p-xiaoming'], claimantName: '李强', staffId: 'staff-liu' },
      'counter',
    );
    expect(errOld).toContain('已被吊销');
    // 新码可用
    s = ok(
      s,
      { type: 'RedeemVoucher', voucherCode: newCode, personIds: ['p-xiaoming'], claimantName: '李强', staffId: 'staff-liu' },
      'counter',
    );
    expect(person(s, 'p-xiaoming').status).toBe('handed_over');
    expectInvariantsOk(s);
  });

  it('更正领回范围后旧凭证立即失效', () => {
    let s = seedState();
    s = ok(
      s,
      { type: 'CorrectAuthorization', authorizationId: 'auth-li', personIds: ['p-xiaohong'], reason: '现场确认李小明由其母亲另行接回' },
      'reviewer',
    );
    // 旧授权被取代，旧凭证立即失效
    expect(auth(s, 'auth-li').status).toBe('superseded');
    expect(s.vouchers.find((v) => v.code === 'V-8K2N-4Q7X')?.status).toBe('superseded');
    const err = fail(
      s,
      { type: 'RedeemVoucher', voucherCode: 'V-8K2N-4Q7X', personIds: ['p-xiaohong'], claimantName: '李强', staffId: 'staff-zhang' },
      'counter',
    );
    expect(err).toContain('失效');
    // 新授权为第 2 版，更正记录可追溯
    const next = s.authorizations.find((a) => a.correctionOf === 'auth-li')!;
    expect(next.version).toBe(2);
    expect(next.scope).toEqual(['p-xiaohong']);
    expect(next.correctionReason).toContain('母亲');
    expectInvariantsOk(s);
  });
});

describe('现场双审路径', () => {
  it('两名不同工作人员各自确认后完成交接；同一人不能代签', () => {
    let s = seedState();
    // 种子会话 ds-zhao 第一复核人为张明：张明不能自己再当第二复核人
    const errSame = fail(s, { type: 'ConfirmDualReview', sessionId: 'ds-zhao', staffId: 'staff-zhang', approve: true }, 'counter');
    expect(errSame).toContain('不能由同一人');
    // 刘洋作为第二复核人确认 → 交接完成
    s = ok(s, { type: 'ConfirmDualReview', sessionId: 'ds-zhao', staffId: 'staff-liu', approve: true }, 'counter');
    expect(person(s, 'p-zhaoting').status).toBe('handed_over');
    const h = s.handovers.find((x) => x.personIds.includes('p-zhaoting'))!;
    expect(h.method).toBe('dual_review');
    expect(h.staffIds).toEqual(['staff-zhang', 'staff-liu']);
    expectInvariantsOk(s);
  });

  it('第二复核人退回则交接取消，人员仍在照护名单', () => {
    let s = seedState();
    s = ok(s, { type: 'ConfirmDualReview', sessionId: 'ds-zhao', staffId: 'staff-chen', approve: false }, 'counter');
    expect(person(s, 'p-zhaoting').status).toBe('in_care');
    expect(s.handovers).toHaveLength(0);
    expectInvariantsOk(s);
  });

  it('双柜台并发确认同一人员，后到者收到冲突', () => {
    let s = seedState();
    // 柜台一（张明）：为李小红发起双审
    s = ok(
      s,
      { type: 'StartDualReview', authorizationId: 'auth-li', personIds: ['p-xiaohong'], claimantName: '李强', staffId: 'staff-zhang' },
      'counter',
    );
    const session = waitingSessionOf(s, 'auth-li')!;
    // 柜台二（刘洋，另一标签页）：用凭证核销同一人 —— 先完成
    s = ok(
      s,
      { type: 'RedeemVoucher', voucherCode: 'V-8K2N-4Q7X', personIds: ['p-xiaohong'], claimantName: '李强', staffId: 'staff-liu' },
      'counter',
    );
    expect(person(s, 'p-xiaohong').status).toBe('handed_over');
    // 柜台一的第二复核人（陈静）再确认 → 事务重核发现冲突
    const err = fail(s, { type: 'ConfirmDualReview', sessionId: session.id, staffId: 'staff-chen', approve: true }, 'counter');
    expect(err).toContain('只允许一个有效交接结果');
    expect(s.handovers.filter((h) => h.personIds.includes('p-xiaohong') && h.status !== 'reversed')).toHaveLength(1);
    expectInvariantsOk(s);
  });

  it('已交接人员不能再次发起双审', () => {
    let s = seedState();
    s = ok(s, { type: 'ConfirmDualReview', sessionId: 'ds-zhao', staffId: 'staff-liu', approve: true }, 'counter');
    const err = fail(
      s,
      { type: 'StartDualReview', authorizationId: 'auth-zhao', personIds: ['p-zhaoting'], claimantName: '赵敏', staffId: 'staff-chen' },
      'counter',
    );
    expect(err).toContain('只允许一个有效交接结果');
    expectInvariantsOk(s);
  });
});

describe('交接后撤销授权', () => {
  it('未交接者仍有人照护，已交接者不能回到可再次领回状态', () => {
    let s = seedState();
    // 先交接李小明（凭证）
    s = ok(
      s,
      { type: 'RedeemVoucher', voucherCode: 'V-8K2N-4Q7X', personIds: ['p-xiaoming'], claimantName: '李强', staffId: 'staff-zhang' },
      'counter',
    );
    // 撤销授权
    s = ok(s, { type: 'RevokeAuthorization', authorizationId: 'auth-li', reason: '申请人家属内部协商变更' }, 'reviewer');
    expect(auth(s, 'auth-li').status).toBe('revoked');
    // 未交接的李小红仍有人照护
    expect(person(s, 'p-xiaohong').status).toBe('in_care');
    // 已交接的李小明保持已交接，交接记录仍然有效
    expect(person(s, 'p-xiaoming').status).toBe('handed_over');
    expect(effectiveHandoverOf(s, 'p-xiaoming')).toBeTruthy();
    // 撤销后该授权不能再用于任何交接
    const err = fail(
      s,
      { type: 'StartDualReview', authorizationId: 'auth-li', personIds: ['p-xiaohong'], claimantName: '李强', staffId: 'staff-liu' },
      'counter',
    );
    expect(err).toContain('已撤销');
    // 也不能再签发凭证
    fail(s, { type: 'IssueVoucher', authorizationId: 'auth-li' }, 'reviewer');
    expectInvariantsOk(s);
  });
});

describe('错误交接与人工事故处理', () => {
  it('错误交接进入事故处理；寻回后恢复照护并可重新走授权流程', () => {
    let s = seedState();
    s = ok(
      s,
      { type: 'RedeemVoucher', voucherCode: 'V-8K2N-4Q7X', personIds: ['p-xiaoming'], claimantName: '李强', staffId: 'staff-zhang' },
      'counter',
    );
    const h = s.handovers.find((x) => x.personIds.includes('p-xiaoming'))!;
    // 标记错误交接 → 事故处理中，不在照护名单也不可再被领回
    s = ok(s, { type: 'MarkHandoverError', handoverId: h.id, reason: '领回人身份存疑，现场报警核实' }, 'counter');
    expect(person(s, 'p-xiaoming').status).toBe('incident');
    expect(s.incidents).toHaveLength(1);
    const errDuring = fail(
      s,
      { type: 'StartDualReview', authorizationId: 'auth-li', personIds: ['p-xiaoming'], claimantName: '李强', staffId: 'staff-liu' },
      'counter',
    );
    expect(errDuring).toContain('事故处理中');
    expectInvariantsOk(s);
    // 事故处理：人员寻回，恢复照护
    const inc = s.incidents[0];
    s = ok(s, { type: 'ResolveIncident', incidentId: inc.id, resolution: 'returned_to_care', note: '核实为误领，人员已寻回' }, 'reviewer');
    expect(person(s, 'p-xiaoming').status).toBe('in_care');
    expect(s.handovers.find((x) => x.id === h.id)?.status).toBe('reversed');
    // 恢复照护后可重新走授权流程：原授权仍有效，可签发新凭证再次办理
    s = ok(s, { type: 'IssueVoucher', authorizationId: 'auth-li' }, 'reviewer');
    const code2 = voucherCode(s, 'auth-li');
    s = ok(
      s,
      { type: 'RedeemVoucher', voucherCode: code2, personIds: ['p-xiaoming'], claimantName: '李强', staffId: 'staff-liu' },
      'counter',
    );
    expect(person(s, 'p-xiaoming').status).toBe('handed_over');
    expectInvariantsOk(s);
  });

  it('事故复核确认交接无误则保持已交接', () => {
    let s = seedState();
    s = ok(s, { type: 'ConfirmDualReview', sessionId: 'ds-zhao', staffId: 'staff-liu', approve: true }, 'counter');
    const h = s.handovers.find((x) => x.personIds.includes('p-zhaoting'))!;
    s = ok(s, { type: 'MarkHandoverError', handoverId: h.id, reason: '家属事后提出异议' }, 'reviewer');
    const inc = s.incidents[0];
    s = ok(s, { type: 'ResolveIncident', incidentId: inc.id, resolution: 'confirm_handover', note: '复核材料齐全，交接无误' }, 'reviewer');
    expect(person(s, 'p-zhaoting').status).toBe('handed_over');
    expect(s.handovers.find((x) => x.id === h.id)?.status).toBe('confirmed');
    expectInvariantsOk(s);
  });
});

describe('权限与幂等', () => {
  it('柜台以外角色不能执行交接；审核员以外不能管理凭证', () => {
    const s = seedState();
    fail(
      s,
      { type: 'RedeemVoucher', voucherCode: 'V-8K2N-4Q7X', personIds: ['p-xiaoming'], claimantName: '李强', staffId: 'staff-zhang' },
      'receptionist',
    );
    fail(s, { type: 'IssueVoucher', authorizationId: 'auth-zhao' }, 'counter');
    fail(s, { type: 'RevokeAuthorization', authorizationId: 'auth-li', reason: 'x' }, 'counter');
  });

  it('相同 commandId 重发只生效一次', () => {
    let s = seedState();
    const cmd: AnyCmd = {
      type: 'RedeemVoucher',
      commandId: 'redeem-1',
      voucherCode: 'V-8K2N-4Q7X',
      personIds: ['p-xiaoming'],
      claimantName: '李强',
      staffId: 'staff-zhang',
    };
    const first = run(s, cmd, 'counter');
    expect(first.error).toBeUndefined();
    s = first.state;
    const second = run(s, cmd, 'counter');
    expect(second.error).toBeUndefined();
    expect(second.receipts.find((r) => r.kind === 'duplicate_submission')).toBeTruthy();
    expect(s.handovers.filter((h) => h.personIds.includes('p-xiaoming'))).toHaveLength(1);
    expectInvariantsOk(s);
  });
});
