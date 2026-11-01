@echo off
rem Shim (2026-11-02): restart must also work when invoked from the app dir.
rem The 2026-11-02 incident: calling _launch8080.bat from a wrong cwd failed with
rem 'not recognized' and the OLD server kept serving (silent no-restart).
rem Always route through the real script next to this file's parent.
call "%~dp0..\_launch8080.bat" %*
