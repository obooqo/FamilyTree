-- 配偶重构：配偶不再是独立 person，也不占 relations 边。
-- 配偶是挂在某个人物身上的「附属属性」：
--   spouses        配偶实体（姓名、出生年、籍贯）
--   person_spouses 人物 ↔ 配偶的对应关系（一人可多位配偶）
CREATE TABLE IF NOT EXISTS spouses (
  id           CHAR(36)    NOT NULL,
  name         VARCHAR(64) NOT NULL,
  birth_year   SMALLINT    NULL,
  native_place VARCHAR(64) NULL,
  gender       VARCHAR(16) NOT NULL DEFAULT 'unknown',
  is_deleted   TINYINT(1)  NOT NULL DEFAULT 0,
  created_at   DATETIME    NOT NULL,
  updated_at   DATETIME    NOT NULL,
  PRIMARY KEY (id),
  KEY idx_spouses_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

CREATE TABLE IF NOT EXISTS person_spouses (
  id         CHAR(36)   NOT NULL,
  person_id  CHAR(36)   NOT NULL,
  spouse_id  CHAR(36)   NOT NULL,
  sort_order INT        NOT NULL DEFAULT 0,
  is_deleted TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME   NOT NULL,
  updated_at DATETIME   NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_person_spouse (person_id, spouse_id),
  KEY idx_person_spouses_person (person_id),
  KEY idx_person_spouses_spouse (spouse_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
