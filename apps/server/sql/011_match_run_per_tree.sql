-- 配额从"按用户"改成"按树"：每棵树每天一次

-- 旧记录是用户级的，没有 tree_id，直接重建
DROP TABLE IF EXISTS match_runs;

CREATE TABLE match_runs (
  id              CHAR(36)    NOT NULL,
  user_id         CHAR(36)    NOT NULL,
  tree_id         CHAR(36)    NOT NULL,
  -- 按 UTC+8 算出的 YYYYMMDD，唯一键兜住并发重复提交
  day_key         CHAR(8)     NOT NULL,
  ran_at          DATETIME    NOT NULL,
  candidate_count INT         NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uk_match_runs_tree_day (tree_id, day_key),
  KEY idx_match_runs_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
