-- Отправка текста в окно Codex Desktop.
-- osascript send-to-codex.applescript /tmp/msg.txt 700 900 send
-- Аргументы: файл с текстом, x, y композера, send (отправить) | draft (только вставить)
on run argv
	set msgPath to item 1 of argv
	set px to (item 2 of argv) as integer
	set py to (item 3 of argv) as integer
	set doSend to (count of argv) ≥ 4 and (item 4 of argv) is "send"
	set t to read POSIX file msgPath as «class utf8»
	tell application "System Events"
		set frontmost of process "ChatGPT" to true
		delay 0.4
		-- клик по композеру; если не попали, скорректировать px/py по скриншоту
		click at {px, py}
		delay 0.4
		keystroke "a" using command down
		delay 0.2
		key code 51
		delay 0.2
	end tell
	set the clipboard to t
	tell application "System Events"
		tell process "ChatGPT" to click menu item "Paste" of menu "Edit" of menu bar 1
		delay 0.3
		if doSend then key code 36
	end tell
end run
