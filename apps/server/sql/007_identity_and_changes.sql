-- 合谱地基 1：跨树同一人档案（一个「人」可以有多个分身，每个分身是一条人物记录）
CREATE TABLE IF NOT EXISTS identities (
  id         CHAR(36) NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 分身归属：一个人物记录只属于一个身份
CREATE TABLE IF NOT EXISTS identity_members (
  person_id   CHAR(36) NOT NULL,
  identity_id CHAR(36) NOT NULL,
  tree_id     CHAR(36) NOT NULL,
  created_at  DATETIME NOT NULL,
  PRIMARY KEY (person_id),
  KEY idx_identity_members_identity (identity_id),
  KEY idx_identity_members_tree (tree_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 合谱地基 2：变更留痕。谁、什么时候、把哪个字段从什么改成了什么
CREATE TABLE IF NOT EXISTS person_changes (
  id          CHAR(36)     NOT NULL,
  tree_id     CHAR(36)     NOT NULL,
  person_id   CHAR(36)     NOT NULL,
  actor_id    CHAR(36)     NULL,
  op          VARCHAR(16)  NOT NULL,
  field_name  VARCHAR(32)  NULL,
  old_value   TEXT         NULL,
  new_value   TEXT         NULL,
  created_at  DATETIME     NOT NULL,
  PRIMARY KEY (id),
  KEY idx_person_changes_person (person_id, created_at),
  KEY idx_person_changes_tree (tree_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
