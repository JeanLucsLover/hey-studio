// Hey! Studio as a desktop app. No console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    hey_studio_lib::run()
}
