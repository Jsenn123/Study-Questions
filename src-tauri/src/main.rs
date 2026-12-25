// 发布构建下隐藏控制台窗口（Windows GUI 子系统）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    study_questions_lib::run();
}
