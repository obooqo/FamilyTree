-- 用户注册：给 users 加上密码哈希（scrypt$salt$hash）。
-- 之前只有魔法链接登录（首次登录自动建号），这条让注册/登录彻底不依赖邮件。
ALTER TABLE users ADD COLUMN password_hash VARCHAR(191) NULL AFTER display_name;
