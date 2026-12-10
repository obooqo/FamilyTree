-- ============================================================
-- 003 关系链印证 + 站内私信
--
-- 关系识别：候选不只是「两个人像」，还要看「他们的亲属对不对得上」。
-- 当两边至少有一条亲属关系同名对应（如双方父亲都是张德昌），
-- 视为关系链印证，由系统主动发起确认，双方可站内沟通后再决定。
-- ============================================================

ALTER TABLE candidates ADD COLUMN chain_verified TINYINT(1) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS messages (
  id            CHAR(36) NOT NULL,
  candidate_id  CHAR(36) NOT NULL,
  sender_id     CHAR(36) NOT NULL,   -- 'system' 表示系统发起
  body          TEXT     NOT NULL,
  created_at    DATETIME NOT NULL,
  read_at       DATETIME NULL,
  PRIMARY KEY (id),
  KEY idx_messages_candidate (candidate_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
