-- 融合落地：记录某棵树的全部内容已经复制进另一棵树，保证同一对树只复制一次
CREATE TABLE IF NOT EXISTS tree_forks (
  target_tree_id CHAR(36) NOT NULL,
  source_tree_id CHAR(36) NOT NULL,
  copied_persons INT      NOT NULL DEFAULT 0,
  created_at     DATETIME NOT NULL,
  PRIMARY KEY (target_tree_id, source_tree_id),
  KEY idx_tree_forks_source (source_tree_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
