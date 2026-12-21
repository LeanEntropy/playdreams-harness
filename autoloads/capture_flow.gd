extends RefCounted
## One capture's state machine, driven by the Screenshot autoload (screenshot.gd).
##
##     ARMED -> READY -> DRAWN    -> SAVED | ERROR
##                    \-> DEADLINE -> ERROR
##
## ARMED: the deadline clock is running. READY: the capture point is reached and a draw is
## requested. DRAWN: the injected draw signal fired. DEADLINE: the clock passed the deadline first
## (it is a transient state that always lands in ERROR with `error=draw_timeout`).
##
## Why it exists (I078/I080): the autoload used to `await RenderingServer.frame_post_draw` with no
## bound. A window the OS stops compositing (macOS occlusion, a minimized or locked session) never
## draws, so that await never returned and the runner hung until its own kill. The autoload now
## forces draws and polls this machine; the deadline is absolute from `arm()`, and a terminal state
## is final — a late `mark_ready()` or draw can never resurrect a capture that already failed.
##
## Both the draw signal and the clock are INJECTED, so tests drive every transition without a
## renderer (tests/godot/test_capture_flow.gd).

## Emitted once with the `[SCREENSHOT] error=...` line when the capture fails.
signal error_marker(line: String)

enum State { ARMED, READY, DRAWN, DEADLINE, SAVED, ERROR }

var state: State = State.ARMED
var error_code: String = ""
## Every state entered, in order (ARMED first) — what a test asserts the path against.
var history: Array[State] = [State.ARMED]

var _clock: Callable
var _draw_signal: Signal
var _deadline_msec: int = 0
var _label: String = ""


## `clock` returns the current time in milliseconds (e.g. `Time.get_ticks_msec`).
## `draw_signal` fires once per rendered frame (e.g. `RenderingServer.frame_post_draw`).
func _init(label: String, clock: Callable, draw_signal: Signal, deadline_ms: int) -> void:
	_label = label
	_clock = clock
	_draw_signal = draw_signal
	_deadline_msec = int(clock.call()) + maxi(0, deadline_ms)
	_draw_signal.connect(_on_drawn)


## Disconnect from the draw signal. Call once the capture is finished with the machine.
func dispose() -> void:
	if _draw_signal.is_connected(_on_drawn):
		_draw_signal.disconnect(_on_drawn)


## The capture point is reached; a draw is now awaited. Ignored outside ARMED, so a call after
## the deadline cannot bring a failed capture back.
func mark_ready() -> void:
	if state == State.ARMED and not _expire():
		_enter(State.READY)


## Re-check the deadline. Returns the (possibly updated) state.
func tick() -> State:
	_expire()
	return state


## Is the machine finished (SAVED or ERROR)?
func is_terminal() -> bool:
	return state == State.SAVED or state == State.ERROR


## The frame was read and written. Only valid from DRAWN.
func mark_saved() -> void:
	if state == State.DRAWN:
		_enter(State.SAVED)


## Fail with `code` (e.g. `save_failed`) from any non-terminal state.
func fail(code: String) -> void:
	if is_terminal():
		return
	error_code = code
	_enter(State.ERROR)
	error_marker.emit("[SCREENSHOT] error=%s label=%s" % [code, _label])


func _on_drawn() -> void:
	if state == State.READY and not _expire():
		_enter(State.DRAWN)


## ARMED/READY past the deadline -> DEADLINE -> ERROR(draw_timeout). Returns true if it expired.
func _expire() -> bool:
	if state != State.ARMED and state != State.READY:
		return false
	if int(_clock.call()) < _deadline_msec:
		return false
	_enter(State.DEADLINE)
	fail("draw_timeout")
	return true


func _enter(next: State) -> void:
	state = next
	history.append(next)
