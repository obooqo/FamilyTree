-- 树级融合：每棵树有唯一始祖（根），融合发生在「根 ↔ 某棵树里的一个节点」这一级
ALTER TABLE trees ADD COLUMN root_person_id char(36) NULL AFTER title;

-- 候选的作用域：person = 人级（旧模型，枝节比对），root = 树级（始祖对齐，现行）
ALTER TABLE candidates ADD COLUMN scope varchar(16) NOT NULL DEFAULT 'person' AFTER chain_verified;

CREATE INDEX idx_candidates_scope ON candidates (scope);
