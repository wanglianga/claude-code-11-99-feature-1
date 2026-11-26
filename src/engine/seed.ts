import type { ShelterState } from './types';

/**
 * 虚构演示数据，严格对应题目示例：
 * - A 房 6 床，有无障碍设施；B 房 6 床，普通房，已有 2 人实际入住（王芳与女儿）
 * - 李强一家 4 人住 A 房，不需无障碍，已同意返所换房（稍后将暂离至 18:00）
 * - 赵敏一家 3 人需要无障碍，已到达待安置
 * - 陈伟 2 人不同意共房、吴磊一家 3 人，用于演示共房同意与并发分房
 *
 * 失散家庭团聚 · 受控交接（关系与材料均为虚构）：
 * - 照护名单 5 人：李小明/李小红（同行家庭李强一家）、王浩 10 岁（同行家庭王芳与女儿）、
 *   王浩 6 岁（同名不同人，同行家庭陈伟）、赵婷（同行家庭赵敏一家）
 * - 申请示例覆盖：已核准（李强→李小明+李小红，已签发一次性凭证；赵敏→赵婷，走现场双审）、
 *   待补材料（王芳→王浩10岁）、证据冲突（陈伟→王浩6岁）
 * - 赵婷的双审会话已等待第二复核人 35 分钟，用于对照「凭证即时核销 vs 双审等待」
 */
export function seedState(): ShelterState {
  const virtualNow = new Date('2026-11-26T15:00:00').getTime();
  return {
    version: 1,
    virtualNow,
    rooms: [
      { id: 'room-A', name: 'A', capacity: 6, accessible: true, status: 'open' },
      { id: 'room-B', name: 'B', capacity: 6, accessible: false, status: 'open' },
    ],
    families: [
      {
        id: 'fam-wang',
        name: '王芳与女儿',
        size: 2,
        needsAccessible: false,
        coRoomConsent: true,
        consentRoomChange: true,
        status: 'checked_in',
        currentRoomId: 'room-B',
      },
      {
        id: 'fam-li',
        name: '李强一家',
        size: 4,
        needsAccessible: false,
        coRoomConsent: true,
        consentRoomChange: true,
        status: 'checked_in',
        currentRoomId: 'room-A',
      },
      {
        id: 'fam-zhao',
        name: '赵敏一家',
        size: 3,
        needsAccessible: true,
        coRoomConsent: true,
        consentRoomChange: false,
        status: 'registered',
      },
      {
        id: 'fam-chen',
        name: '陈伟',
        size: 2,
        needsAccessible: false,
        coRoomConsent: false,
        consentRoomChange: false,
        status: 'registered',
      },
      {
        id: 'fam-wu',
        name: '吴磊一家',
        size: 3,
        needsAccessible: false,
        coRoomConsent: true,
        consentRoomChange: true,
        status: 'registered',
      },
    ],
    assignments: [
      {
        id: 'as-wang',
        familyId: 'fam-wang',
        roomId: 'room-B',
        beds: 2,
        kind: 'checkin',
        status: 'active',
        createdAt: virtualNow - 3 * 3600_000,
        confirmedAt: virtualNow - 3 * 3600_000,
      },
      {
        id: 'as-li',
        familyId: 'fam-li',
        roomId: 'room-A',
        beds: 4,
        kind: 'checkin',
        status: 'active',
        createdAt: virtualNow - 2 * 3600_000,
        confirmedAt: virtualNow - 2 * 3600_000,
      },
    ],
    promises: [],
    contactTasks: [],
    receipts: [
      {
        seq: 1,
        id: 'R1',
        at: virtualNow,
        kind: 'seed',
        actor: '系统',
        summary: '演示数据已就绪（虚构家庭与房间，全部数据仅保存在本浏览器）',
        lines: [
          'A 房 6 床（无障碍）；B 房 6 床（普通房）',
          '王芳与女儿 2 人在住 B 房；李强一家 4 人在住 A 房（不需无障碍，已同意返所换房）',
          '赵敏一家 3 人需无障碍，等待安置；陈伟 2 人未同意共房；吴磊一家 3 人等待安置',
          '演示时间 15:00，可用右上角按钮推进时间',
        ],
      },
      {
        seq: 2,
        id: 'R2',
        at: virtualNow,
        kind: 'seed',
        actor: '系统',
        summary: '团聚交接演示数据已就绪（虚构关系与材料）',
        lines: [
          '照护名单 5 人：李小明、李小红、王浩(10岁)、王浩(6岁，同名不同人)、赵婷',
          '已核准：李强→李小明+李小红（已签发一次性凭证）；赵敏→赵婷（现场双审等待第二复核人 35 分钟）',
          '待补材料：王芳→王浩(10岁)；证据冲突：陈伟→王浩(6岁)',
        ],
      },
    ],
    pending: [],
    commandLog: [],
    seqCounter: 2,
    ...seedReunite(virtualNow),
  };
}

/** 团聚交接演示数据（虚构）；状态迁移时也用它补齐旧数据缺失的字段 */
export function seedReunite(virtualNow: number): Pick<
  ShelterState,
  'persons' | 'requests' | 'authorizations' | 'vouchers' | 'handovers' | 'dualSessions' | 'incidents' | 'staff'
> {
  return {
    staff: [
      { id: 'staff-zhang', name: '张明' },
      { id: 'staff-liu', name: '刘洋' },
      { id: 'staff-chen', name: '陈静' },
    ],
    persons: [
      {
        id: 'p-xiaoming',
        receptionNo: 'P-1001',
        name: '李小明',
        age: 8,
        familyId: 'fam-li',
        note: '与家人走散，由巡逻队送至照护点',
        status: 'in_care',
        registeredAt: virtualNow - 5 * 3600_000,
      },
      {
        id: 'p-xiaohong',
        receptionNo: 'P-1002',
        name: '李小红',
        age: 5,
        familyId: 'fam-li',
        note: '与哥哥李小明同行',
        status: 'in_care',
        registeredAt: virtualNow - 5 * 3600_000,
      },
      {
        id: 'p-wanghao10',
        receptionNo: 'P-1003',
        name: '王浩',
        age: 10,
        familyId: 'fam-wang',
        status: 'in_care',
        registeredAt: virtualNow - 4 * 3600_000,
      },
      {
        id: 'p-wanghao6',
        receptionNo: 'P-1004',
        name: '王浩',
        age: 6,
        familyId: 'fam-chen',
        note: '与 P-1003 同名不同人',
        status: 'in_care',
        registeredAt: virtualNow - 3 * 3600_000,
      },
      {
        id: 'p-zhaoting',
        receptionNo: 'P-1005',
        name: '赵婷',
        age: 12,
        familyId: 'fam-zhao',
        status: 'in_care',
        registeredAt: virtualNow - 2 * 3600_000,
      },
    ],
    requests: [
      {
        id: 'req-li',
        reqNo: 'REQ-1001',
        claimantName: '李强',
        claimantIdNo: 'ID-FIC-10001',
        relation: '父亲',
        targetName: '李小明',
        targetAge: 8,
        materials: ['户口簿复印件', '学校证明'],
        status: 'approved',
        createdAt: virtualNow - 2 * 3600_000,
        reviewedAt: virtualNow - 90 * 60_000,
      },
      {
        id: 'req-zhao',
        reqNo: 'REQ-1002',
        claimantName: '赵敏',
        claimantIdNo: 'ID-FIC-10002',
        relation: '母亲',
        targetName: '赵婷',
        targetAge: 12,
        materials: ['户口簿复印件'],
        status: 'approved',
        createdAt: virtualNow - 100 * 60_000,
        reviewedAt: virtualNow - 80 * 60_000,
      },
      {
        id: 'req-wang',
        reqNo: 'REQ-1003',
        claimantName: '王芳',
        claimantIdNo: 'ID-FIC-10003',
        relation: '母亲',
        targetName: '王浩',
        targetAge: 10,
        materials: ['口头描述'],
        status: 'need_more',
        reviewNote: '仅有口头描述，请补充户口簿或学校证明等书面材料',
        createdAt: virtualNow - 70 * 60_000,
        reviewedAt: virtualNow - 60 * 60_000,
      },
      {
        id: 'req-chen',
        reqNo: 'REQ-1004',
        claimantName: '陈伟',
        claimantIdNo: 'ID-FIC-10004',
        relation: '叔父',
        targetName: '王浩',
        targetAge: 6,
        materials: ['照片一张', '手写情况说明'],
        status: 'conflict',
        reviewNote: '照片年龄特征与登记信息矛盾，手写说明与接待记录不一致，证据冲突待核实',
        createdAt: virtualNow - 50 * 60_000,
        reviewedAt: virtualNow - 40 * 60_000,
      },
    ],
    authorizations: [
      {
        id: 'auth-li',
        requestId: 'req-li',
        version: 1,
        claimantName: '李强',
        claimantIdNo: 'ID-FIC-10001',
        relation: '父亲',
        scope: ['p-xiaoming', 'p-xiaohong'],
        status: 'active',
        createdAt: virtualNow - 90 * 60_000,
      },
      {
        id: 'auth-zhao',
        requestId: 'req-zhao',
        version: 1,
        claimantName: '赵敏',
        claimantIdNo: 'ID-FIC-10002',
        relation: '母亲',
        scope: ['p-zhaoting'],
        status: 'active',
        createdAt: virtualNow - 80 * 60_000,
      },
    ],
    vouchers: [
      {
        id: 'v-li',
        authorizationId: 'auth-li',
        code: 'V-8K2N-4Q7X',
        status: 'issued',
        issuedAt: virtualNow - 85 * 60_000,
      },
    ],
    handovers: [],
    dualSessions: [
      {
        id: 'ds-zhao',
        authorizationId: 'auth-zhao',
        personIds: ['p-zhaoting'],
        claimantName: '赵敏',
        initiatedBy: 'staff-zhang',
        initiatedAt: virtualNow - 35 * 60_000,
        status: 'waiting_second',
      },
    ],
    incidents: [],
  };
}
