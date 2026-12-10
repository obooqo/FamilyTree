-- 人物档案扩展：可选的联系方式与生平，以及生死状态
ALTER TABLE persons
  ADD COLUMN address  VARCHAR(191) NULL COMMENT '详细地址，仅树 owner 可见',
  ADD COLUMN bio      TEXT         NULL COMMENT '个人简介',
  ADD COLUMN phone    VARCHAR(32)  NULL COMMENT '联系电话，仅树 owner 可见',
  ADD COLUMN is_alive TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '1=在世 0=离世';
