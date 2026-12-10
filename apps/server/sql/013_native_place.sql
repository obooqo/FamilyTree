-- 「居住城市」改为「籍贯」。
-- 语义变化：原来记的是现居城市，现在记的是祖籍/原籍（跨代比对更稳，祖辈迁居后籍贯通常仍是老家）。
-- 列名同步改为 native_place，数据保留不动。
ALTER TABLE persons CHANGE COLUMN city native_place VARCHAR(64) NOT NULL;
