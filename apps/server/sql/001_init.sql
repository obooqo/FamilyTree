-- ============================================================
-- genealogy 初始化 DDL
-- 目标：MySQL 5.2.0-falcon-alpha 兼容
-- 约束：不使用 JSON / CTE / 生成列 / utf8mb4 / 索引前缀超过 255 字符
-- 说明：所有时间为 UTC 的 DATETIME；所有布尔用 TINYINT(1)
-- ============================================================

-- 用户：登录邮箱与人物联系邮箱严格分离
CREATE TABLE IF NOT EXISTS users (
  id            CHAR(36)     NOT NULL,
  email         VARCHAR(191) NOT NULL,
  display_name  VARCHAR(64)  NULL,
  created_at    DATETIME     NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 魔法链接令牌：只存 hash，不存明文
CREATE TABLE IF NOT EXISTS login_tokens (
  id           CHAR(36)     NOT NULL,
  email        VARCHAR(191) NOT NULL,
  token_hash   CHAR(64)     NOT NULL,
  expires_at   DATETIME     NOT NULL,
  consumed_at  DATETIME     NULL,
  created_at   DATETIME     NOT NULL,
  PRIMARY KEY (id),
  KEY idx_login_tokens_hash (token_hash),
  KEY idx_login_tokens_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 树：一个用户可拥有多棵树
CREATE TABLE IF NOT EXISTS trees (
  id                  CHAR(36)     NOT NULL,
  owner_id            CHAR(36)     NOT NULL,
  title               VARCHAR(128) NOT NULL,
  visibility          VARCHAR(16)  NOT NULL DEFAULT 'private',
  forked_from_tree    CHAR(36)     NULL,
  forked_at_snapshot  CHAR(36)     NULL,
  created_at          DATETIME     NOT NULL,
  PRIMARY KEY (id),
  KEY idx_trees_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 人物：必填仅姓名、出生年月、城市、性别
CREATE TABLE IF NOT EXISTS persons (
  id           CHAR(36)    NOT NULL,
  tree_id      CHAR(36)    NOT NULL,
  name         VARCHAR(64) NOT NULL,
  birth_year   SMALLINT    NOT NULL,
  birth_month  TINYINT     NULL,
  city         VARCHAR(64) NOT NULL,
  gender       VARCHAR(8)  NOT NULL,
  email        VARCHAR(191) NULL,
  note         TEXT        NULL,
  source       VARCHAR(16) NOT NULL DEFAULT 'local',
  is_deleted   TINYINT(1)  NOT NULL DEFAULT 0,
  created_at   DATETIME    NOT NULL,
  updated_at   DATETIME    NOT NULL,
  PRIMARY KEY (id),
  KEY idx_persons_tree (tree_id),
  KEY idx_persons_name_year (name, birth_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 关系：a --kind--> b
CREATE TABLE IF NOT EXISTS relations (
  id          CHAR(36)   NOT NULL,
  tree_id     CHAR(36)   NOT NULL,
  a_id        CHAR(36)   NOT NULL,
  b_id        CHAR(36)   NOT NULL,
  kind        VARCHAR(8) NOT NULL,
  note        TEXT       NULL,
  is_deleted  TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_relations_tree (tree_id),
  KEY idx_relations_a (a_id),
  KEY idx_relations_b (b_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 已确认的同一人链接（跨树）
CREATE TABLE IF NOT EXISTS same_as_links (
  id                CHAR(36) NOT NULL,
  tree_id           CHAR(36) NOT NULL,
  local_person_id   CHAR(36) NOT NULL,
  target_tree_id    CHAR(36) NOT NULL,
  target_person_id  CHAR(36) NOT NULL,
  snapshot          TEXT     NULL,
  confirmed_by      CHAR(36) NOT NULL,
  created_at        DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_links_local (local_person_id),
  KEY idx_links_target (target_person_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 分块倒排表：替代 pg_trgm，一人多键，键上建索引
CREATE TABLE IF NOT EXISTS block_keys (
  person_id  CHAR(36)     NOT NULL,
  block_key  VARCHAR(191) NOT NULL,
  PRIMARY KEY (person_id, block_key),
  KEY idx_block_keys_key (block_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 分量物化：person -> 虚拟人物
CREATE TABLE IF NOT EXISTS components (
  person_id     CHAR(36) NOT NULL,
  component_id  CHAR(36) NOT NULL,
  version       INT      NOT NULL DEFAULT 1,
  updated_at    DATETIME NOT NULL,
  PRIMARY KEY (person_id),
  KEY idx_components_component (component_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 匹配候选：派生数据，可清空重建
CREATE TABLE IF NOT EXISTS candidates (
  id           CHAR(36)    NOT NULL,
  person_a_id  CHAR(36)    NOT NULL,
  person_b_id  CHAR(36)    NOT NULL,
  score        INT         NOT NULL,
  reasons      TEXT        NULL,
  status       VARCHAR(16) NOT NULL DEFAULT 'open',
  created_at   DATETIME    NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_candidates_pair (person_a_id, person_b_id),
  KEY idx_candidates_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
