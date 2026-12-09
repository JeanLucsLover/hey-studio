@echo off
rem Starts Hey! Studio (development version) and opens it in your browser.
rem Needs Deno: winget install DenoLand.Deno
cd /d "%~dp0.."
start "" http://localhost:8137/
deno run -A dev/serve.js
