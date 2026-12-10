-- 融合之后的长效关联：一对树一条记录，双向生效，可解绑
CREATE TABLE IF NOT EXISTS tree_links (
  id           CHAR(36) NOT NULL,
  tree_a       CHAR(36) NOT NULL,
  tree_b       CHAR(36) NOT NULL,
  mode         VARCHAR(8) NOT NULL DEFAULT 'notify',
  status       VARCHAR(8) NOT NULL DEFAULT 'active',
  a_cursor_seq BIGINT NOT NULL DEFAULT 0,
  b_cursor_seq BIGINT NOT NULL DEFAULT 0,
  created_at   DATETIME NOT NULL,
  revoked_at   DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tree_links_pair (tree_a, tree_b),
  KEY idx_tree_links_b (tree_b)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- 关联变动：从某棵树流向另一棵树的待办/记录
CREATE TABLE IF NOT EXISTS tree_link_events (
  id             CHAR(36)    NOT NULL,
  link_id        CHAR(36)    NOT NULL,
  from_tree_id   CHAR(36)    NOT NULL,
  to_tree_id     CHAR(36)    NOT NULL,
  kind           VARCHAR(16) NOT NULL,
  person_id      CHAR(36)    NOT NULL,
  peer_person_id CHAR(36)    NULL,
  person_name    VARCHAR(64) NOT NULL,
  field_name     VARCHAR(32) NULL,
  old_value      TEXT        NULL,
  new_value      TEXT        NULL,
  conflict       TINYINT(1)  NOT NULL DEFAULT 0,
  status         VARCHAR(8)  NOT NULL DEFAULT 'pending',
  created_at     DATETIME    NOT NULL,
  acted_at       DATETIME    NULL,
  PRIMARY KEY (id),
  KEY idx_link_events_to (to_tree_id, status),
  KEY idx_link_events_link (link_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
