@tool
class_name PopupSkin
extends Resource
## FRAMEWORK — the skin artifact: a typed bundle of texture slots + palette + fonts + metrics.
##
## A skin IS a PopupSkin `.tres` + its PNG folder (§1.2 Option C). Components never read this
## directly — PopupSkinComposer derives a self-contained Popup* Theme from it, and that Theme is
## the only runtime interface. Typed per the adjudication (§ table #12): `Font` not `FontFile`,
## `Vector4i` margins, typed `Dictionary`s — no weak untyped bags.

@export var id: StringName = &"unnamed"
@export var title: String = ""

@export_group("Frame")
@export var popup_frame: Texture2D
@export var header_bar: Texture2D
@export var footer_bar: Texture2D
@export_group("Buttons")
@export var close_disc: Texture2D
@export var nav_disc: Texture2D
@export var primary_pill: Texture2D
@export var secondary_pill: Texture2D
@export var offer_pill: Texture2D
@export_group("Content")
@export var card_bg: Texture2D
@export var row_bg: Texture2D
@export var toggle_track_on: Texture2D
@export var toggle_track_off: Texture2D
@export var toggle_knob: Texture2D
@export var badge_disc: Texture2D

@export_group("Palette")
@export var scrim_color: Color = Color(0, 0, 0, 0.55)
@export var title_color: Color = Color(0.227, 0.141, 0.082)
@export var title_outline_color: Color = Color(0, 0, 0, 0)
@export var body_text_color: Color = Color(0.227, 0.141, 0.082)
@export var subtext_color: Color = Color(0.4, 0.34, 0.28)
@export var button_text_color: Color = Color(1, 1, 1)
@export var button_text_outline_color: Color = Color(0, 0, 0, 0)
@export var icon_tint: Color = Color.WHITE
@export var glyph_tint: Color = Color.WHITE
@export var owned_color: Color = Color(0.247, 0.663, 0.306)

@export_group("Fonts")
@export var display_font: Font
@export var body_font: Font

@export_group("Icons (optional overrides)")
@export var icon_overrides: Dictionary[StringName, Texture2D]

@export_group("Metrics (rarely changed — defaults come from the contract)")
## Per-slot procedural fill override (slot id -> Color). Empty = use the contract's default fill.
@export var surface_tints: Dictionary[StringName, Color]
## Per-slot procedural border colour override (slot id -> Color). Only affects the StyleBoxFlat
## fallback; a skin uses this to paint its own outline colour (e.g. the brown skin's black sticker
## borders) without editing the shared contract. Empty = use the contract's default border colour.
@export var border_tints: Dictionary[StringName, Color]
## Per-slot procedural border width override [l,t,r,b]. Empty = uniform contract borderW on all
## sides. A zero side removes that border edge (e.g. borderless rows, bottom-only header rule).
@export var border_widths: Dictionary[StringName, Vector4i]
## Per-slot procedural corner radius override [tl,tr,br,bl]. Empty = uniform contract radius on
## all corners. Enables top-only (header) / bottom-only (footer) rounding.
@export var corner_radii: Dictionary[StringName, Vector4i]
## Per-slot nine-slice margin override [l,t,r,b]. Empty = use the contract's default margins.
@export var margins: Dictionary[StringName, Vector4i]
## Per-slot baked-shadow expand override [l,t,r,b]. Empty = use the contract's default expand.
@export var expand_margins: Dictionary[StringName, Vector4i]
## Per-state modulate override ("hover"/"pressed"/... -> Color). Empty = use the contract's tints.
@export var state_tints: Dictionary[StringName, Color]

## The explicit skin texture for a slot id, or null (→ procedural fallback).
func texture_for(slot_id: StringName) -> Texture2D:
	match slot_id:
		&"popup_frame": return popup_frame
		&"header_bar": return header_bar
		&"footer_bar": return footer_bar
		&"close_disc": return close_disc
		&"nav_disc": return nav_disc
		&"primary_pill": return primary_pill
		&"secondary_pill": return secondary_pill
		&"offer_pill": return offer_pill
		&"card_bg": return card_bg
		&"row_bg": return row_bg
		&"toggle_track_on": return toggle_track_on
		&"toggle_track_off": return toggle_track_off
		&"toggle_knob": return toggle_knob
		&"badge_disc": return badge_disc
		_: return null

## A named palette color (the color half of the skin), or `fallback` when the key is unknown.
func palette_color(key: StringName, fallback: Color = Color.WHITE) -> Color:
	match key:
		&"scrim_color": return scrim_color
		&"title_color": return title_color
		&"title_outline_color": return title_outline_color
		&"body_text_color": return body_text_color
		&"subtext_color": return subtext_color
		&"button_text_color": return button_text_color
		&"button_text_outline_color": return button_text_outline_color
		&"icon_tint": return icon_tint
		&"glyph_tint": return glyph_tint
		&"owned_color": return owned_color
		_: return fallback

## The skin's procedural surface fill for a slot, or a transparent sentinel when unset
## (the composer then falls back to the contract's default fill).
func surface_tint_for(slot_id: StringName) -> Color:
	var c: Color = surface_tints.get(slot_id, Color.TRANSPARENT)
	return c

## The skin's procedural border colour for a slot, or a transparent sentinel when unset
## (the composer then falls back to the contract's default border colour).
func border_tint_for(slot_id: StringName) -> Color:
	return border_tints.get(slot_id, Color.TRANSPARENT)

## Per-side border widths [l,t,r,b], or Vector4i(-1,-1,-1,-1) when unset (→ contract uniform).
func border_widths_for(slot_id: StringName) -> Vector4i:
	return border_widths.get(slot_id, Vector4i(-1, -1, -1, -1))

## Per-corner radii [tl,tr,br,bl], or Vector4i(-1,-1,-1,-1) when unset (→ contract uniform).
func corner_radii_for(slot_id: StringName) -> Vector4i:
	return corner_radii.get(slot_id, Vector4i(-1, -1, -1, -1))

func font_for(role: StringName) -> Font:
	if role == &"body":
		return body_font
	return display_font
