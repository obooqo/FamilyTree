-- ============================================================
-- 002 跨账号双方确认协议
-- 背景：候选可能来自两个不同用户。任何一方都不能单方面
--       把对方的记录挂到自己树上，必须双方各自确认。
-- 同一 owner 的两棵树之间仍为单方确认（自己不需要跟自己协商）。
-- ============================================================

CREATE TABLE IF NOT EXISTS candidate_consents (
  candidate_id  CHAR(36)    NOT NULL,
  user_id       CHAR(36)    NOT NULL,
  decision      VARCHAR(8)  NOT NULL,   -- confirm / reject
  created_at    DATETIME    NOT NULL,
  PRIMARY KEY (candidate_id, user_id),
  KEY idx_consents_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
