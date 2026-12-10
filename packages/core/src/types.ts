/**
 * 核心领域类型。
 *
 * 设计原则：
 * - 事实（人物、关系、确认链接）持久化；
 * - 匹配候选是派生数据，可丢弃、可重算；
 * - 共识树不落库，是事实之上的实时投影。
 */

export type Gender = 'male' | 'female' | 'unknown';

/** 人物事实：本地节点，归属某棵树（某个用户维护的谱） */
export interface Person {
  id: string;
  treeId: string;
  /** 必填：姓名 */
  name: string;
  /** 必填：出生年（只到年月，不精确到日） */
  birthYear: number;
  birthMonth: number | null;
  /** 必填：籍贯（祖籍/原籍，只到市） */
  nativePlace: string;
  /** 必填：性别（男/女/未知） */
  gender: Gender;
  /** 联系邮箱：仅 tree owner 可见，公开视图必须剥离 */
  email?: string;
  /** 联系电话：仅 tree owner 可见，公开视图必须剥离 */
  phone?: string;
  /** 详细地址：现居住地，比籍贯更精确，仅 tree owner 可见 */
  address?: string;
  /** 个人简介 / 生平 */
  bio?: string;
  /** 在世（默认）还是已离世 */
  alive?: boolean;
  note?: string;
  /**
   * 姻亲（配偶）姓名，来自人物属性而非关系边。
   * 姻亲不是独立人物，不参与祖先判定、不当候选，只用于关系链印证。
   */
  spouseNames?: string[];
}

/** 关系边的语义方向以 a -> b 解释 */
export type RelationKind = 'parent' | 'child' | 'spouse';

export interface Relation {
  id: string;
  treeId: string;
  aId: string;
  bId: string;
  kind: RelationKind;
}

/**
 * 已确认的 same-as 链接（持久化事实）。
 * 表示“本树的 localPerson 与目标树的 targetPerson 是同一人”。
 * 生产环境会额外冻结 target 字段快照，这里内存模型只保留身份关系。
 */
export interface SameAsLink {
  id: string;
  treeId: string;
  localPersonId: string;
  targetTreeId: string;
  targetPersonId: string;
  confirmedBy: string;
  createdAt: string;
}

/** 匹配候选（派生数据）：系统认为两个节点可能是同一人 */
export interface Candidate {
  personAId: string;
  personBId: string;
  /** 0-100 的置信度 */
  score: number;
  reasons: string[];
  /** 至少一条亲属关系在两边对得上（关系链印证） */
  chainVerified?: boolean;
}

/** 单个事实字段上的冲突（不同来源给出不同值） */
export interface FieldConflict {
  field: 'name' | 'birthYear' | 'birthMonth' | 'nativePlace' | 'gender';
  values: Array<{ value: string | number | null; personId: string }>;
}

/** 虚拟人物：same-as 连通分量的聚合视图 */
export interface VirtualPerson {
  componentId: string;
  /** 分量内所有本地节点 id */
  members: string[];
  displayName: string;
  birthYear: number | null;
  birthMonth: number | null;
  nativePlace: string | null;
  gender: Gender;
  /** 涉及多少棵树 */
  treeCount: number;
  conflicts: FieldConflict[];
}

/** 分量层面的关系边（已去重） */
export interface VirtualRelation {
  aComponentId: string;
  bComponentId: string;
  kind: RelationKind;
}

/** 虚拟树：实时投影结果 */
export interface VirtualTree {
  persons: VirtualPerson[];
  relations: VirtualRelation[];
}
