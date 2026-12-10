-- 手动"寻找族人"的执行记录：同一用户每天只允许一次
CREATE TABLE IF NOT EXISTS match_runs (
  id              CHAR(36)    NOT NULL,
  user_id         CHAR(36)    NOT NULL,
  -- 按 UTC+8 算出的 YYYYMMDD，用唯一键兜住并发重复提交
  day_key         CHAR(8)     NOT NULL,
  ran_at          DATETIME    NOT NULL,
  candidate_count INT         NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uk_match_runs_user_day (user_id, day_key),
  KEY idx_match_runs_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
