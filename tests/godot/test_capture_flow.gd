extends GutTest
## The capture state machine (autoloads/capture_flow.gd) with an injected clock and draw signal —
## no renderer involved, so this runs headless (I078/I080).

## Stands in for RenderingServer.frame_post_draw.
signal fake_draw

const CaptureFlow := preload("res://autoloads/capture_flow.gd")
const DEADLINE_MS := 1000

var _now_msec: int = 0
var _markers: Array[String] = []


func before_each() -> void:
	_now_msec = 5000
	_markers.clear()


func _clock() -> int:
	return _now_msec


func _make_flow() -> CaptureFlow:
	var flow: CaptureFlow = CaptureFlow.new("shot", _clock, fake_draw, DEADLINE_MS)
	flow.error_marker.connect(func(line: String) -> void: _markers.append(line))
	return flow


func test_draw_never_arrives_reaches_deadline_then_error_and_emits_marker() -> void:
	var flow: CaptureFlow = _make_flow()
	flow.mark_ready()
	assert_eq(flow.tick(), CaptureFlow.State.READY, "before the deadline it keeps waiting")
	_now_msec += DEADLINE_MS
	assert_eq(flow.tick(), CaptureFlow.State.ERROR)
	assert_eq(flow.error_code, "draw_timeout")
	var expected: Array[CaptureFlow.State] = [
		CaptureFlow.State.ARMED,
		CaptureFlow.State.READY,
		CaptureFlow.State.DEADLINE,
		CaptureFlow.State.ERROR,
	]
	assert_eq(flow.history, expected, "the path ran through DEADLINE")
	assert_eq(_markers, ["[SCREENSHOT] error=draw_timeout label=shot"] as Array[String])
	flow.dispose()


func test_draw_before_deadline_reaches_saved() -> void:
	var flow: CaptureFlow = _make_flow()
	flow.mark_ready()
	_now_msec += DEADLINE_MS - 1
	fake_draw.emit()
	assert_eq(flow.state, CaptureFlow.State.DRAWN)
	flow.mark_saved()
	assert_eq(flow.state, CaptureFlow.State.SAVED)
	assert_true(flow.is_terminal())
	_now_msec += DEADLINE_MS * 10
	assert_eq(flow.tick(), CaptureFlow.State.SAVED, "a saved capture never times out afterwards")
	assert_eq(_markers.size(), 0, "no error marker on success")
	flow.dispose()


func test_mark_ready_after_deadline_cannot_resurrect_the_capture() -> void:
	var flow: CaptureFlow = _make_flow()
	_now_msec += DEADLINE_MS + 5
	flow.mark_ready()
	assert_eq(flow.state, CaptureFlow.State.ERROR, "the late ready lands in ERROR, not READY")
	fake_draw.emit()
	flow.mark_saved()
	flow.mark_ready()
	assert_eq(flow.state, CaptureFlow.State.ERROR, "a late draw or save cannot revive it either")
	assert_false(flow.history.has(CaptureFlow.State.READY))
	assert_eq(_markers.size(), 1, "the marker is emitted exactly once")
	flow.dispose()


func test_draw_before_ready_is_ignored() -> void:
	var flow: CaptureFlow = _make_flow()
	fake_draw.emit()
	assert_eq(flow.state, CaptureFlow.State.ARMED, "a frame drawn before the capture point is stale")
	flow.dispose()
