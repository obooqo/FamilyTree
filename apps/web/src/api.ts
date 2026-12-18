/** 统一 API 客户端：相对路径走 Vite 代理，自动携带 cookie */

export interface ApiError {
  error: string;
  message: string;
}

export class ApiRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'include',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const err = data as ApiError | null;
    throw new ApiRequestError(
      err?.error ?? 'UNKNOWN',
      err?.message ?? `请求失败（${res.status}）`,
      res.status,
    );
  }
  return data as T;
}

export const api = {
  // 认证
  register: (email: string, password: string, displayName: string | undefined, agree: boolean) =>
    request<{ pending: boolean; sent: boolean; devLink?: string }>('POST', '/auth/register', {
      email,
      password,
      displayName,
      agree,
    }),
  login: (email: string, password: string) =>
    request<{ ok: boolean; user: { id: string; email: string; displayName: string | null } }>(
      'POST',
      '/auth/login',
      { email, password },
    ),
  requestMagicLink: (email: string, agree: boolean) =>
    request<{ sent: boolean; devLink?: string }>('POST', '/auth/magic-link', { email, agree }),
  verifyToken: (token: string) =>
    request<{ ok: boolean; email: string }>('POST', '/auth/verify', { token }),
  forgotPassword: (email: string) =>
    request<{ sent: boolean; devLink?: string }>('POST', '/auth/forgot-password', { email }),
  resetPassword: (token: string, password: string) =>
    request<{ ok: boolean; user: { id: string; email: string; displayName: string | null } }>(
      'POST',
      '/auth/reset-password',
      { token, password },
    ),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean; user: { id: string; email: string; displayName: string | null } }>(
      'POST',
      '/auth/change-password',
      { currentPassword, newPassword },
    ),
  me: () => request<{ id: string; email: string; displayName: string | null }>('GET', '/auth/me'),
  logout: () => request<{ ok: boolean }>('POST', '/auth/logout'),
  /** 导出账号数据：走 fetch 拿 blob 并触发浏览器下载 */
  downloadAccountExport: async (): Promise<void> => {
    const res = await fetch('/api/account/export', { credentials: 'include' });
    if (!res.ok) {
      const text = await res.text();
      let data: ApiError | null = null;
      try { data = JSON.parse(text) as ApiError; } catch { data = null; }
      throw new ApiRequestError(data?.error ?? 'UNKNOWN', data?.message ?? `导出失败（${res.status}）`, res.status);
    }
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') ?? '';
    const m = /filename="([^"]+)"/.exec(cd);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = m?.[1] ?? 'familytree-export.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  deleteAccount: (password: string, confirmText: string) =>
    request<{ ok: boolean; deletedTrees: number; deletedPersons: number }>('POST', '/account/delete', {
      password,
      confirmText,
    }),

  // 树
  listTrees: () =>
    request<Array<{ id: string; title: string; visibility: string; createdAt: string }>>(
      'GET',
      '/trees',
    ),
  createTree: (title: string) =>
    request<{ id: string; title: string }>('POST', '/trees', { title }),

  // 人物
  listPersons: (treeId: string) =>
    request<PersonDto[]>('GET', `/trees/${treeId}/persons`),
  createPerson: (treeId: string, p: PersonInput) =>
    request<PersonDto>('POST', `/trees/${treeId}/persons`, p),
  updatePerson: (personId: string, p: PersonInput) =>
    request<PersonDto>('PUT', `/persons/${personId}`, p),
  /** cascade=true 时连下面整条支一起删 */
  deletePerson: (personId: string, cascade = false) =>
    request<{ ok: boolean; deleted: number }>(
      'DELETE',
      `/persons/${personId}${cascade ? '?cascade=1' : ''}`,
    ),

  /** 上传/更换人物头像：image 为客户端裁好的 240×240 JPEG dataURL */
  uploadPersonPhoto: (personId: string, image: string) =>
    request<{ ok: boolean; photoUrl: string }>('PUT', `/persons/${personId}/photo`, { image }),
  deletePersonPhoto: (personId: string) =>
    request<{ ok: boolean }>('DELETE', `/persons/${personId}/photo`),

  // 关系
  listRelations: (treeId: string) =>
    request<RelationDto[]>('GET', `/trees/${treeId}/relations`),
  createRelation: (treeId: string, r: RelationInput) =>
    request<{ id: string }>('POST', `/trees/${treeId}/relations`, r),
  deleteRelation: (relationId: string) =>
    request<{ ok: boolean }>('DELETE', `/relations/${relationId}`),

  // 匹配
  listCandidates: (treeId?: string) =>
    request<CandidateDto[]>('GET', `/candidates${treeId ? `?treeId=${treeId}` : ''}`),
  confirmCandidate: (id: string) =>
    request<{ ok: boolean; linkId: string | null; linked: boolean; pending: boolean }>(
      'POST',
      `/candidates/${id}/confirm`,
    ),
  dismissCandidate: (id: string) =>
    request<{ ok: boolean }>('POST', `/candidates/${id}/dismiss`),
  listMessages: (candidateId: string) =>
    request<MessageDto[]>('GET', `/candidates/${candidateId}/messages`),
  postMessage: (candidateId: string, body: string) =>
    request<{ ok: boolean; id: string }>('POST', `/candidates/${candidateId}/messages`, {
      body,
    }),
  virtualTree: () => request<VirtualTreeDto>('GET', '/virtual-tree'),
  listConsolidations: (treeId: string) =>
    request<ConsolidationDto[]>('GET', `/trees/${treeId}/consolidations`),

  // 寻找族人：按树手动触发，每棵树每天一次
  matchingStatus: () => request<MatchStatusDto>('GET', '/matching/status'),
  searchKin: (treeId: string) =>
    request<{ candidateCount: number; newPairs: number; ranAt: string; treeId: string }>(
      'POST',
      '/matching/search',
      { treeId },
    ),

  // 融合后的长效关联
  listTreeLinks: (treeId: string) =>
    request<TreeLinkDto[]>('GET', `/trees/${treeId}/links`),
  revokeTreeLink: (linkId: string, treeId: string) =>
    request<{ ok: boolean }>('DELETE', `/tree-links/${linkId}?treeId=${treeId}`),
  listLinkEvents: (treeId: string) =>
    request<LinkEventDto[]>('GET', `/trees/${treeId}/link-events`),
  acceptLinkEvent: (eventId: string, treeId: string) =>
    request<{ ok: boolean }>('POST', `/link-events/${eventId}/accept`, { treeId }),
  ignoreLinkEvent: (eventId: string, treeId: string) =>
    request<{ ok: boolean }>('POST', `/link-events/${eventId}/ignore`, { treeId }),

  // 只读分享
  getTreeShare: (treeId: string) =>
    request<{ share: TreeShareDto | null }>('GET', `/trees/${treeId}/share`),
  createTreeShare: (treeId: string, expiresInDays?: number | null) =>
    request<{ share: TreeShareDto }>('POST', `/trees/${treeId}/share`, { expiresInDays }),
  revokeTreeShare: (treeId: string) =>
    request<{ ok: boolean; revoked: number }>('DELETE', `/trees/${treeId}/share`),
  /** 匿名只读：凭分享 token 拉公开投影 */
  getShare: (token: string) =>
    request<PublicShareDto>('GET', `/share/${encodeURIComponent(token)}`),
};

export interface TreeShareDto {
  token: string;
  createdAt: string;
  expiresAt: string | null;
}

/** 分享视图的公开人物字段：服务端只返回这些，不含电话/住址/邮箱/简介/备注 */
export interface PublicPersonDto {
  id: string;
  name: string;
  birthYear: number;
  birthMonth: number | null;
  nativePlace: string;
  gender: 'male' | 'female' | 'unknown';
  alive: boolean;
  spouses: SpouseDto[];
}

export interface PublicShareDto {
  tree: { title: string };
  persons: PublicPersonDto[];
  relations: RelationDto[];
}

export interface TreeMatchStatusDto {
  treeId: string;
  title: string;
  canRun: boolean;
  lastRunAt: string | null;
  lastCount: number;
  personCount: number;
  rootName: string | null;
}

export interface MatchStatusDto {
  trees: TreeMatchStatusDto[];
  nextAt: string;
}

export interface TreeLinkDto {
  id: string;
  peerTreeId: string;
  peerTitle: string;
  mode: string;
  status: string;
  createdAt: string;
}

export interface LinkEventDto {
  id: string;
  kind: 'new_person' | 'field_change' | 'deletion' | 'new_relation' | 'remove_relation';
  fromTreeId: string;
  fromTreeTitle: string;
  personId: string;
  peerPersonId: string | null;
  personName: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  conflict: boolean;
  status: string;
  createdAt: string;
}

export interface ConsolidationDto {
  personId: string;
  personName: string;
  componentSize: number;
  peers: Array<{
    linkId: string;
    personId: string;
    name: string;
    birthYear: number;
    nativePlace: string;
    treeTitle: string;
  }>;
}

export interface PersonDto {
  id: string;
  name: string;
  birthYear: number;
  birthMonth: number | null;
  nativePlace: string;
  gender: 'male' | 'female' | 'unknown';
  email: string | null;
  /** 详细地址（可选，仅本树可见） */
  address: string | null;
  /** 个人简介（可选） */
  bio: string | null;
  /** 联系电话（可选，仅本树可见） */
  phone: string | null;
  /** 人物头像地址（240×240 JPEG，需登录且有该树读权限）；未设置时为 null */
  photoUrl: string | null;
  /** 在世 true / 离世 false */
  alive: boolean;
  note: string | null;
  /** 配偶属性：挂在本人身上的附属信息，不是独立人物 */
  spouses: SpouseDto[];
  /** 融合复制进来的人：其原始归属族谱 */
  originTreeId?: string;
  originTreeTitle?: string;
  fromOtherTree?: boolean;
}

export interface SpouseDto {
  id: string;
  name: string;
  birthYear: number | null;
  nativePlace: string | null;
  gender: 'male' | 'female' | 'unknown';
}

export interface SpouseInput {
  name: string;
  birthYear?: number | null;
  nativePlace?: string | null;
  gender?: 'male' | 'female' | 'unknown';
}

export interface PersonInput {
  name: string;
  birthYear: number;
  birthMonth?: number | null;
  nativePlace: string;
  gender: 'male' | 'female' | 'unknown';
  email?: string | null;
  address?: string | null;
  bio?: string | null;
  phone?: string | null;
  alive?: boolean;
  note?: string | null;
  spouses?: SpouseInput[];
}

export interface RelationDto {
  id: string;
  aId: string;
  bId: string;
  /** child 只用于读历史数据，新建关系只允许 parent */
  kind: 'parent' | 'child' | 'spouse';
}

export interface RelationInput {
  aId: string;
  bId: string;
  kind: 'parent';
}

export interface CandidateDto {
  id: string;
  score: number;
  reasons: string[];
  status: string;
  isMine: boolean;
  myTreeId: string | null;
  iConfirmed: boolean;
  peerConfirmed: boolean;
  awaitingMe: boolean;
  /** 关系链印证：两边至少一条亲属关系互相对得上，由系统主动发起 */
  chainVerified: boolean;
  /** root = 树级融合（始祖对齐），person = 旧的人级比对 */
  scope: string;
  a: {
    id: string;
    name: string;
    birthYear: number;
    nativePlace: string;
    treeId: string;
    treeTitle: string;
    isMine: boolean;
  };
  b: {
    id: string;
    name: string;
    birthYear: number;
    nativePlace: string;
    treeId: string;
    treeTitle: string;
    isMine: boolean;
  };
}

export interface VirtualTreeDto {
  persons: Array<{
    componentId: string;
    members: string[];
    displayName: string;
    birthYear: number | null;
    birthMonth: number | null;
    nativePlace: string | null;
    gender: string;
    treeCount: number;
    conflicts: Array<{ field: string; values: Array<{ value: unknown; personId: string }> }>;
    memberDetails: Array<{
      id: string;
      name: string;
      birthYear: number;
      nativePlace: string;
      treeId: string;
      treeTitle: string;
    }>;
  }>;
  relations: Array<{ aComponentId: string; bComponentId: string; kind: string }>;
}

export interface MessageDto {
  id: string;
  senderId: string;
  /** 系统发起的开场说明 */
  isSystem: boolean;
  isMine: boolean;
  body: string;
  createdAt: string;
  readAt: string | null;
}
