-- 变更记录需要稳定顺序：同秒内的多条改动靠自增序号区分先后
ALTER TABLE person_changes ADD COLUMN seq BIGINT NOT NULL AUTO_INCREMENT UNIQUE FIRST;
