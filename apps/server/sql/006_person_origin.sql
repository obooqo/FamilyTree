-- 人物原始归属树：fork 复制进来的人保留其来源，避免链式复制时把自己的内容再抄一遍
ALTER TABLE persons ADD COLUMN origin_tree_id CHAR(36) NULL AFTER tree_id;
UPDATE persons SET origin_tree_id = tree_id WHERE origin_tree_id IS NULL;
CREATE INDEX idx_persons_origin ON persons (origin_tree_id);
