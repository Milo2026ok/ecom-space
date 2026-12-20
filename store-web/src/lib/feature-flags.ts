/**
 * 独立商店功能开关（构建期生效）。
 *
 * 使用教程当前临时停用：
 *  - 前台导航、首页、个人中心、商品详情、订单详情与支付结果中的教程入口/文案统一由本开关隐藏；
 *  - 教程页面源码保留在 src/pages/_tutorials、src/pages/_tutorial（下划线前缀不会被 Astro 生成路由），
 *    恢复时改回 src/pages/tutorials、src/pages/tutorial；
 *  - Worker 数据表 store_tutorials、商品 tutorial_slug 字段及 /api/store/tutorials、/api/admin/tutorials/*
 *    接口保持兼容，不删除数据。
 *
 * 恢复步骤：把下面常量改为 true，恢复教程页面目录名，并把 Worker 控制台 TUTORIALS_UI_ENABLED 改回 true。
 */
export const TUTORIALS_ENABLED: boolean = false;
