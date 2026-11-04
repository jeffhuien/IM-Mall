-- 后端测试专用库（tests/conftest.py 默认连接 im_mall_test），与开发库 im_mall 隔离。
-- 只在数据卷首次初始化时由 /docker-entrypoint-initdb.d 执行；已有数据卷时需手动执行一次。
CREATE DATABASE IF NOT EXISTS im_mall_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
GRANT ALL PRIVILEGES ON im_mall_test.* TO 'im_mall'@'%';
