# Realistic Driving (Sim Racing) Technical Design Document

## Godot 4.6 / 4.7 Implementation Specification

This document provides technical specifications for implementing simulation racing games in Godot 4.6 / 4.7 using GDScript.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Core Systems](#2-core-systems)
3. [Vehicle Physics](#3-vehicle-physics)
4. [Tire Model](#4-tire-model)
5. [Track System](#5-track-system)
6. [Race Management](#6-race-management)
7. [Telemetry System](#7-telemetry-system)
8. [UI Implementation](#8-ui-implementation)

---

## 1. Architecture Overview

### Project Structure

```
res://
├── scenes/
│   ├── main_menu.tscn
│   ├── garage.tscn
│   ├── race.tscn
│   └── components/
│       ├── vehicle.tscn
│       ├── wheel.tscn
│       └── track_surface.tscn
├── scripts/
│   ├── autoload/
│   │   ├── game_manager.gd
│   │   ├── physics_settings.gd
│   │   └── telemetry_recorder.gd
│   ├── vehicle/
│   │   ├── vehicle_body.gd
│   │   ├── suspension.gd
│   │   ├── tire_model.gd
│   │   ├── engine.gd
│   │   └── transmission.gd
│   ├── track/
│   │   ├── track_manager.gd
│   │   ├── surface_type.gd
│   │   └── weather_system.gd
│   └── race/
│       ├── race_director.gd
│       └── pit_manager.gd
├── resources/
│   ├── vehicles/
│   ├── tracks/
│   └── setups/
└── data/
    ├── tire_compounds.json
    └── track_data.json
```

### Scene Tree

```
Race
├── Track
│   ├── RoadMesh
│   ├── TrackLimits
│   └── PitLane
├── Vehicles
│   ├── PlayerVehicle
│   └── AIVehicles
├── Environment
│   ├── Weather
│   └── TimeOfDay
├── RaceDirector
└── UI
    ├── HUD
    └── Telemetry
```

---

## 2. Core Systems

### Physics Settings

```gdscript
# physics_settings.gd
extends Node

# Physics timestep
const PHYSICS_FPS: int = 240  # High frequency for accuracy

# World constants
const GRAVITY: float = 9.81
const AIR_DENSITY: float = 1.225  # kg/m³

# Friction coefficients
const ASPHALT_GRIP: float = 1.0
const WET_GRIP_MULTIPLIER: float = 0.7
const KERB_GRIP: float = 0.9
const GRASS_GRIP: float = 0.4
const GRAVEL_GRIP: float = 0.3

func _ready() -> void:
    Engine.physics_ticks_per_second = PHYSICS_FPS
```

### Vehicle Data

```gdscript
# vehicle_data.gd
class_name VehicleData
extends Resource

@export var name: String = ""
@export var manufacturer: String = ""

# Mass and dimensions
@export var mass: float = 1200.0  # kg
@export var wheelbase: float = 2.6  # m
@export var track_width_front: float = 1.6  # m
@export var track_width_rear: float = 1.58  # m
@export var cg_height: float = 0.45  # m

# Engine
@export var max_power: float = 400.0  # HP
@export var max_torque: float = 500.0  # Nm
@export var redline: int = 8000
@export var power_curve: Curve

# Aerodynamics
@export var drag_coefficient: float = 0.35
@export var frontal_area: float = 2.0  # m²
@export var downforce_front: float = 500.0  # N at 100 km/h
@export var downforce_rear: float = 600.0  # N at 100 km/h

# Suspension defaults
@export var default_setup: VehicleSetup
```

---

## 3. Vehicle Physics

### Vehicle Body

```gdscript
# vehicle_body.gd
class_name SimVehicle
extends VehicleBody3D

signal telemetry_updated(data: Dictionary)

var vehicle_data: VehicleData
var current_setup: VehicleSetup

# Components
var engine: Engine
var transmission: Transmission
var wheels: Array[SimWheel] = []

# State
var speed_kmh: float = 0.0
var lateral_g: float = 0.0
var longitudinal_g: float = 0.0
var yaw_rate: float = 0.0

# Input
var throttle_input: float = 0.0
var brake_input: float = 0.0
var steering_input: float = 0.0
var clutch_input: float = 0.0

# Forces
var total_downforce: float = 0.0
var total_drag: float = 0.0

@onready var wheel_fl: SimWheel = $WheelFL
@onready var wheel_fr: SimWheel = $WheelFR
@onready var wheel_rl: SimWheel = $WheelRL
@onready var wheel_rr: SimWheel = $WheelRR

func _ready() -> void:
    wheels = [wheel_fl, wheel_fr, wheel_rl, wheel_rr]
    _initialize_components()

func _initialize_components() -> void:
    engine = Engine.new()
    engine.initialize(vehicle_data)
    add_child(engine)

    transmission = Transmission.new()
    transmission.initialize(vehicle_data)
    add_child(transmission)

func initialize(data: VehicleData, setup: VehicleSetup) -> void:
    vehicle_data = data
    current_setup = setup
    mass = data.mass

    # Apply setup to wheels
    for wheel in wheels:
        wheel.apply_setup(setup)

func _physics_process(delta: float) -> void:
    _update_inputs()
    _calculate_forces()
    _apply_engine_torque()
    _update_telemetry()

func _update_inputs() -> void:
    # Get input with force feedback consideration
    pass

func _calculate_forces() -> void:
    var speed_ms = linear_velocity.length()
    speed_kmh = speed_ms * 3.6

    # Aerodynamic drag
    var speed_squared = speed_ms * speed_ms
    total_drag = 0.5 * PhysicsSettings.AIR_DENSITY * vehicle_data.drag_coefficient * \
                 vehicle_data.frontal_area * speed_squared

    # Aerodynamic downforce (increases with speed squared)
    var downforce_multiplier = speed_squared / (100.0 / 3.6) ** 2
    var front_downforce = vehicle_data.downforce_front * downforce_multiplier
    var rear_downforce = vehicle_data.downforce_rear * downforce_multiplier
    total_downforce = front_downforce + rear_downforce

    # Apply downforce to wheels
    wheel_fl.add_downforce(front_downforce * 0.5)
    wheel_fr.add_downforce(front_downforce * 0.5)
    wheel_rl.add_downforce(rear_downforce * 0.5)
    wheel_rr.add_downforce(rear_downforce * 0.5)

    # Apply drag
    var drag_force = -linear_velocity.normalized() * total_drag
    apply_central_force(drag_force)

    # Calculate G-forces
    var local_velocity = transform.basis.inverse() * linear_velocity
    lateral_g = (local_velocity.x - _previous_lateral_velocity) / (delta * PhysicsSettings.GRAVITY)
    longitudinal_g = (local_velocity.z - _previous_longitudinal_velocity) / (delta * PhysicsSettings.GRAVITY)
    _previous_lateral_velocity = local_velocity.x
    _previous_longitudinal_velocity = local_velocity.z

var _previous_lateral_velocity: float = 0.0
var _previous_longitudinal_velocity: float = 0.0

func _apply_engine_torque() -> void:
    var rpm = engine.get_rpm()
    var torque = engine.get_torque(throttle_input)

    # Through transmission
    var wheel_torque = transmission.get_output_torque(torque, rpm)

    # Apply to driven wheels (assuming RWD)
    wheel_rl.apply_drive_torque(wheel_torque * 0.5)
    wheel_rr.apply_drive_torque(wheel_torque * 0.5)

func _update_telemetry() -> void:
    var data = {
        "speed": speed_kmh,
        "rpm": engine.get_rpm(),
        "gear": transmission.current_gear,
        "throttle": throttle_input,
        "brake": brake_input,
        "steering": steering_input,
        "lateral_g": lateral_g,
        "longitudinal_g": longitudinal_g,
        "tire_temps": _get_tire_temps(),
        "tire_wear": _get_tire_wear()
    }
    telemetry_updated.emit(data)

func _get_tire_temps() -> Array:
    return wheels.map(func(w): return w.temperature)

func _get_tire_wear() -> Array:
    return wheels.map(func(w): return w.wear_percentage)
```

### Suspension System

```gdscript
# suspension.gd
class_name Suspension
extends Node

var spring_rate: float = 80000.0  # N/m
var damper_compression: float = 5000.0  # Ns/m
var damper_rebound: float = 6000.0  # Ns/m
var ride_height: float = 0.1  # m
var anti_roll_bar: float = 10000.0  # Nm/rad

var current_compression: float = 0.0
var compression_velocity: float = 0.0

func calculate_force(wheel_load: float, velocity: float) -> float:
    compression_velocity = velocity

    # Spring force (Hooke's law)
    var spring_force = spring_rate * current_compression

    # Damper force (velocity dependent)
    var damper_force: float
    if velocity > 0:  # Compression
        damper_force = damper_compression * velocity
    else:  # Rebound
        damper_force = damper_rebound * velocity

    return spring_force + damper_force

func update_compression(new_compression: float) -> void:
    current_compression = clampf(new_compression, 0, ride_height * 2)
```

### Engine

```gdscript
# engine.gd
class_name Engine
extends Node

var vehicle_data: VehicleData
var current_rpm: float = 1000.0
var idle_rpm: float = 1000.0
var max_rpm: float = 8000.0

var fuel_consumption_rate: float = 0.0001  # per rev at full throttle
var current_fuel: float = 50.0  # liters
var temperature: float = 80.0  # celsius

func initialize(data: VehicleData) -> void:
    vehicle_data = data
    max_rpm = data.redline
    idle_rpm = 1000.0

func get_rpm() -> float:
    return current_rpm

func get_torque(throttle: float) -> float:
    # Get torque from power curve
    var rpm_normalized = (current_rpm - idle_rpm) / (max_rpm - idle_rpm)
    var power_factor = vehicle_data.power_curve.sample(rpm_normalized)

    var base_torque = vehicle_data.max_torque * power_factor
    return base_torque * throttle

func update_rpm(wheel_rpm: float, gear_ratio: float, final_drive: float) -> void:
    var target_rpm = wheel_rpm * gear_ratio * final_drive
    target_rpm = clampf(target_rpm, idle_rpm, max_rpm + 500)

    # Rev limiter
    if target_rpm > max_rpm:
        target_rpm = max_rpm - 200

    current_rpm = lerp(current_rpm, target_rpm, 0.3)

func consume_fuel(throttle: float, delta: float) -> void:
    var consumption = fuel_consumption_rate * current_rpm * throttle * delta
    current_fuel = maxf(0, current_fuel - consumption)
```

### Transmission

```gdscript
# transmission.gd
class_name Transmission
extends Node

var gear_ratios: Array[float] = [3.5, 2.5, 1.8, 1.4, 1.1, 0.9, 0.75]
var final_drive: float = 3.7
var current_gear: int = 1  # 0 = neutral, -1 = reverse
var reverse_ratio: float = -3.2

var shift_time: float = 0.0
var is_shifting: bool = false
const SHIFT_DURATION: float = 0.1

func initialize(data: VehicleData) -> void:
    # Load gear ratios from data
    pass

func get_output_torque(engine_torque: float, rpm: float) -> float:
    if is_shifting or current_gear == 0:
        return 0.0

    var ratio = get_current_ratio()
    return engine_torque * ratio * final_drive

func get_current_ratio() -> float:
    if current_gear == -1:
        return reverse_ratio
    elif current_gear == 0:
        return 0.0
    else:
        return gear_ratios[current_gear - 1]

func shift_up() -> void:
    if current_gear < gear_ratios.size() and not is_shifting:
        _start_shift(current_gear + 1)

func shift_down() -> void:
    if current_gear > 1 and not is_shifting:
        _start_shift(current_gear - 1)

func _start_shift(target_gear: int) -> void:
    is_shifting = true
    shift_time = SHIFT_DURATION

    await get_tree().create_timer(SHIFT_DURATION).timeout

    current_gear = target_gear
    is_shifting = false

func get_wheel_rpm_from_engine(engine_rpm: float) -> float:
    var ratio = get_current_ratio()
    if ratio == 0:
        return 0
    return engine_rpm / (ratio * final_drive)
```

---

## 4. Tire Model

### Tire Physics

```gdscript
# tire_model.gd
class_name TireModel
extends RefCounted

# Pacejka Magic Formula coefficients
var B: float = 10.0  # Stiffness
var C: float = 1.9   # Shape
var D: float = 1.0   # Peak
var E: float = 0.97  # Curvature

var slip_angle: float = 0.0
var slip_ratio: float = 0.0

var temperature: float = 80.0  # celsius
var optimal_temp: float = 90.0
var temp_range: float = 20.0

var wear_percentage: float = 0.0
var compound: TireCompound

func calculate_lateral_force(normal_load: float, slip_angle_deg: float) -> float:
    slip_angle = slip_angle_deg

    # Temperature grip modifier
    var temp_diff = absf(temperature - optimal_temp)
    var temp_modifier = 1.0 - (temp_diff / temp_range) * 0.3
    temp_modifier = clampf(temp_modifier, 0.5, 1.0)

    # Wear modifier
    var wear_modifier = 1.0 - wear_percentage * 0.3

    # Pacejka Magic Formula
    var x = slip_angle_deg
    var grip = D * temp_modifier * wear_modifier
    var force = grip * sin(C * atan(B * x - E * (B * x - atan(B * x))))

    return force * normal_load

func calculate_longitudinal_force(normal_load: float, slip_ratio_val: float) -> float:
    slip_ratio = slip_ratio_val

    var temp_modifier = _get_temp_modifier()
    var wear_modifier = 1.0 - wear_percentage * 0.3

    var x = slip_ratio_val * 100  # Convert to percentage
    var grip = D * temp_modifier * wear_modifier
    var force = grip * sin(C * atan(B * x - E * (B * x - atan(B * x))))

    return force * normal_load

func _get_temp_modifier() -> float:
    var temp_diff = absf(temperature - optimal_temp)
    var modifier = 1.0 - (temp_diff / temp_range) * 0.3
    return clampf(modifier, 0.5, 1.0)

func update_temperature(energy_input: float, ambient_temp: float, delta: float) -> void:
    # Heat from friction
    temperature += energy_input * 0.001 * delta

    # Cooling
    var cooling_rate = (temperature - ambient_temp) * 0.05 * delta
    temperature -= cooling_rate

    temperature = clampf(temperature, ambient_temp, 150.0)

func update_wear(slip_energy: float, delta: float) -> void:
    var wear_rate = compound.wear_rate * slip_energy * delta
    wear_percentage = minf(wear_percentage + wear_rate, 1.0)

class TireCompound:
    var name: String
    var grip_modifier: float
    var optimal_temp: float
    var wear_rate: float
```

### Wheel Implementation

```gdscript
# sim_wheel.gd
class_name SimWheel
extends VehicleWheel3D

var tire: TireModel
var suspension_component: Suspension

var temperature: float = 25.0
var wear_percentage: float = 0.0

var applied_torque: float = 0.0
var brake_torque: float = 0.0
var additional_downforce: float = 0.0

var angular_velocity: float = 0.0
var slip_ratio: float = 0.0
var slip_angle: float = 0.0

func _ready() -> void:
    tire = TireModel.new()
    suspension_component = Suspension.new()

func apply_setup(setup: VehicleSetup) -> void:
    suspension_component.spring_rate = setup.spring_rate
    suspension_component.damper_compression = setup.damper_compression
    suspension_component.damper_rebound = setup.damper_rebound

func add_downforce(force: float) -> void:
    additional_downforce = force

func apply_drive_torque(torque: float) -> void:
    applied_torque = torque

func apply_brake_torque(torque: float) -> void:
    brake_torque = torque

func _physics_process(delta: float) -> void:
    _calculate_slip()
    _calculate_forces(delta)
    _update_tire_state(delta)

func _calculate_slip() -> void:
    var wheel_speed = angular_velocity * wheel_radius
    var ground_speed = get_contact_body().linear_velocity if get_contact_body() else Vector3.ZERO
    var forward_speed = ground_speed.length()

    # Slip ratio (longitudinal)
    if forward_speed > 0.1:
        slip_ratio = (wheel_speed - forward_speed) / forward_speed
    else:
        slip_ratio = 0.0

    slip_ratio = clampf(slip_ratio, -1.0, 1.0)

    # Slip angle (lateral)
    if forward_speed > 0.1:
        var lateral_velocity = ground_speed.x  # Local lateral
        slip_angle = atan2(lateral_velocity, forward_speed) * RAD_TO_DEG
    else:
        slip_angle = 0.0

func _calculate_forces(delta: float) -> void:
    var normal_load = get_suspension_rest_length() * suspension_component.spring_rate
    normal_load += additional_downforce

    var lateral_force = tire.calculate_lateral_force(normal_load, slip_angle)
    var longitudinal_force = tire.calculate_longitudinal_force(normal_load, slip_ratio)

    # Apply forces through VehicleWheel3D
    engine_force = longitudinal_force + applied_torque / wheel_radius
    brake = brake_torque

func _update_tire_state(delta: float) -> void:
    var slip_energy = absf(slip_ratio) + absf(slip_angle) * 0.01
    tire.update_temperature(slip_energy * 1000, 25.0, delta)
    tire.update_wear(slip_energy, delta)

    temperature = tire.temperature
    wear_percentage = tire.wear_percentage

const RAD_TO_DEG: float = 180.0 / PI
```

---

## 5. Track System

### Track Manager

```gdscript
# track_manager.gd
class_name TrackManager
extends Node3D

var track_data: TrackData
var sectors: Array[TrackSector] = []
var surface_zones: Array[SurfaceZone] = []
var weather_system: WeatherSystem

@onready var racing_line: Path3D = $RacingLine
@onready var pit_lane: PitLane = $PitLane

func initialize(data: TrackData) -> void:
    track_data = data
    _setup_sectors()
    _setup_surfaces()

func _setup_sectors() -> void:
    for sector_data in track_data.sectors:
        var sector = TrackSector.new()
        sector.start_distance = sector_data["start"]
        sector.end_distance = sector_data["end"]
        sectors.append(sector)

func _setup_surfaces() -> void:
    # Define different surface types
    pass

func get_surface_at_position(pos: Vector3) -> SurfaceType:
    for zone in surface_zones:
        if zone.contains(pos):
            return zone.surface_type
    return SurfaceType.ASPHALT

func get_grip_multiplier(pos: Vector3) -> float:
    var surface = get_surface_at_position(pos)
    var base_grip = surface.grip_coefficient
    var weather_modifier = weather_system.get_grip_modifier()
    return base_grip * weather_modifier

class TrackSector:
    var start_distance: float
    var end_distance: float
    var best_time: float = 0.0

class SurfaceZone:
    var bounds: AABB
    var surface_type: SurfaceType

    func contains(pos: Vector3) -> bool:
        return bounds.has_point(pos)
```

### Weather System

```gdscript
# weather_system.gd
class_name WeatherSystem
extends Node

signal weather_changed(condition: WeatherCondition)

enum WeatherCondition { CLEAR, CLOUDY, LIGHT_RAIN, HEAVY_RAIN, STORM }

var current_condition: WeatherCondition = WeatherCondition.CLEAR
var track_wetness: float = 0.0  # 0 = dry, 1 = flooded
var ambient_temperature: float = 25.0
var track_temperature: float = 35.0

var is_dynamic: bool = true
var change_timer: float = 0.0

func _process(delta: float) -> void:
    if is_dynamic:
        _update_weather(delta)
    _update_track_state(delta)

func _update_weather(delta: float) -> void:
    change_timer -= delta
    if change_timer <= 0:
        _potentially_change_weather()
        change_timer = randf_range(60, 300)  # 1-5 minutes

func _potentially_change_weather() -> void:
    # Random weather transitions
    var roll = randf()
    var new_condition = current_condition

    match current_condition:
        WeatherCondition.CLEAR:
            if roll < 0.2:
                new_condition = WeatherCondition.CLOUDY
        WeatherCondition.CLOUDY:
            if roll < 0.3:
                new_condition = WeatherCondition.LIGHT_RAIN
            elif roll < 0.5:
                new_condition = WeatherCondition.CLEAR
        WeatherCondition.LIGHT_RAIN:
            if roll < 0.2:
                new_condition = WeatherCondition.HEAVY_RAIN
            elif roll < 0.5:
                new_condition = WeatherCondition.CLOUDY
        WeatherCondition.HEAVY_RAIN:
            if roll < 0.3:
                new_condition = WeatherCondition.LIGHT_RAIN
            elif roll < 0.1:
                new_condition = WeatherCondition.STORM

    if new_condition != current_condition:
        current_condition = new_condition
        weather_changed.emit(current_condition)

func _update_track_state(delta: float) -> void:
    var target_wetness: float
    match current_condition:
        WeatherCondition.CLEAR, WeatherCondition.CLOUDY:
            target_wetness = 0.0
        WeatherCondition.LIGHT_RAIN:
            target_wetness = 0.3
        WeatherCondition.HEAVY_RAIN:
            target_wetness = 0.7
        WeatherCondition.STORM:
            target_wetness = 1.0

    # Gradual change
    track_wetness = move_toward(track_wetness, target_wetness, 0.01 * delta)

    # Track temperature affected by conditions
    if current_condition == WeatherCondition.CLEAR:
        track_temperature = lerp(track_temperature, ambient_temperature + 15, 0.001)
    else:
        track_temperature = lerp(track_temperature, ambient_temperature + 5, 0.001)

func get_grip_modifier() -> float:
    return 1.0 - (track_wetness * 0.4)  # Up to 40% grip loss when wet
```

---

## 6. Race Management

### Race Director

```gdscript
# race_director.gd
class_name RaceDirector
extends Node

signal session_started(session_type: SessionType)
signal session_ended(results: Array)
signal flag_changed(flag: RaceFlag)
signal penalty_issued(vehicle: SimVehicle, penalty: Penalty)

enum SessionType { PRACTICE, QUALIFYING, RACE }
enum RaceFlag { GREEN, YELLOW, RED, BLUE, CHECKERED }

var current_session: SessionType
var current_flag: RaceFlag = RaceFlag.GREEN
var vehicles: Array[SimVehicle] = []
var lap_times: Dictionary = {}  # Vehicle -> Array of lap times
var positions: Array[SimVehicle] = []

var total_laps: int = 0
var current_lap: int = 0
var safety_car_deployed: bool = false

func start_session(session_type: SessionType, laps: int) -> void:
    current_session = session_type
    total_laps = laps
    current_lap = 0
    current_flag = RaceFlag.GREEN

    for vehicle in vehicles:
        lap_times[vehicle] = []

    session_started.emit(session_type)

func _process(delta: float) -> void:
    _update_positions()
    _check_incidents()
    _check_track_limits()

func _update_positions() -> void:
    positions = vehicles.duplicate()
    positions.sort_custom(_compare_progress)

    for i in range(positions.size()):
        positions[i].race_position = i + 1

func _compare_progress(a: SimVehicle, b: SimVehicle) -> bool:
    var a_progress = a.current_lap * 10000 + a.track_progress
    var b_progress = b.current_lap * 10000 + b.track_progress
    return a_progress > b_progress

func on_lap_complete(vehicle: SimVehicle, lap_time: float) -> void:
    lap_times[vehicle].append(lap_time)

    if vehicle == positions[0]:
        current_lap += 1

        if current_lap >= total_laps:
            _finish_race()

func _check_incidents() -> void:
    # Check for crashes, stopped vehicles, etc.
    for vehicle in vehicles:
        if vehicle.linear_velocity.length() < 1.0 and vehicle.current_lap > 0:
            # Potentially stuck
            pass

func _check_track_limits() -> void:
    for vehicle in vehicles:
        if _is_off_track(vehicle):
            _handle_track_limit_violation(vehicle)

func _is_off_track(vehicle: SimVehicle) -> bool:
    # Check if all wheels off track
    return false

func _handle_track_limit_violation(vehicle: SimVehicle) -> void:
    # Issue warning or penalty
    pass

func issue_penalty(vehicle: SimVehicle, penalty_type: String) -> void:
    var penalty = Penalty.new()
    penalty.type = penalty_type
    penalty.vehicle = vehicle
    penalty_issued.emit(vehicle, penalty)

func _finish_race() -> void:
    current_flag = RaceFlag.CHECKERED
    flag_changed.emit(RaceFlag.CHECKERED)
    session_ended.emit(_compile_results())

func _compile_results() -> Array:
    var results = []
    for i in range(positions.size()):
        results.append({
            "position": i + 1,
            "vehicle": positions[i],
            "total_time": lap_times[positions[i]].reduce(func(a, b): return a + b, 0),
            "best_lap": lap_times[positions[i]].min() if lap_times[positions[i]].size() > 0 else 0,
            "laps": lap_times[positions[i]].size()
        })
    return results

class Penalty:
    var type: String
    var vehicle: SimVehicle
    var time_penalty: float = 0.0
```

---

## 7. Telemetry System

### Telemetry Recorder

```gdscript
# telemetry_recorder.gd
extends Node

signal lap_recorded(lap_data: LapTelemetry)

var current_lap: LapTelemetry
var recording: bool = false
var sample_rate: float = 60.0  # Hz
var sample_timer: float = 0.0

func start_recording() -> void:
    current_lap = LapTelemetry.new()
    recording = true

func stop_recording() -> void:
    recording = false
    lap_recorded.emit(current_lap)

func _physics_process(delta: float) -> void:
    if not recording:
        return

    sample_timer += delta
    if sample_timer >= 1.0 / sample_rate:
        sample_timer = 0.0
        _record_sample()

func _record_sample() -> void:
    var vehicle = get_parent() as SimVehicle
    if not vehicle:
        return

    var sample = TelemetrySample.new()
    sample.timestamp = current_lap.samples.size() / sample_rate
    sample.position = vehicle.global_position
    sample.speed = vehicle.speed_kmh
    sample.throttle = vehicle.throttle_input
    sample.brake = vehicle.brake_input
    sample.steering = vehicle.steering_input
    sample.rpm = vehicle.engine.get_rpm()
    sample.gear = vehicle.transmission.current_gear
    sample.lateral_g = vehicle.lateral_g
    sample.longitudinal_g = vehicle.longitudinal_g

    for i in range(4):
        sample.tire_temps.append(vehicle.wheels[i].temperature)

    current_lap.samples.append(sample)

class LapTelemetry:
    var samples: Array[TelemetrySample] = []
    var lap_time: float = 0.0
    var sector_times: Array[float] = []

class TelemetrySample:
    var timestamp: float
    var position: Vector3
    var speed: float
    var throttle: float
    var brake: float
    var steering: float
    var rpm: float
    var gear: int
    var lateral_g: float
    var longitudinal_g: float
    var tire_temps: Array[float] = []
```

---

## 8. UI Implementation

### Racing HUD

```gdscript
# racing_hud.gd
extends Control

@onready var speed_display: Label = $Speed
@onready var rpm_display: ProgressBar = $RPM
@onready var gear_display: Label = $Gear
@onready var delta_display: Label = $Delta
@onready var position_display: Label = $Position
@onready var lap_display: Label = $Lap
@onready var tire_display: Control = $TireStatus

var vehicle: SimVehicle

func connect_vehicle(v: SimVehicle) -> void:
    vehicle = v
    vehicle.telemetry_updated.connect(_on_telemetry)

func _on_telemetry(data: Dictionary) -> void:
    speed_display.text = "%d" % int(data["speed"])
    rpm_display.value = data["rpm"] / 8000.0 * 100
    gear_display.text = str(data["gear"]) if data["gear"] > 0 else "N"

    _update_tire_display(data["tire_temps"], data["tire_wear"])

func _update_tire_display(temps: Array, wear: Array) -> void:
    var tire_labels = tire_display.get_children()
    for i in range(4):
        var temp = temps[i]
        var color = _temp_to_color(temp)
        tire_labels[i].modulate = color
        tire_labels[i].text = "%d°" % int(temp)

func _temp_to_color(temp: float) -> Color:
    if temp < 70:
        return Color.BLUE
    elif temp < 85:
        return Color.GREEN
    elif temp < 100:
        return Color.YELLOW
    else:
        return Color.RED
```

---

## Performance Guidelines

### Physics Optimization

| System | Target |
|--------|--------|
| Physics tick | 240 Hz |
| Tire calculation | < 0.5ms |
| Vehicle total | < 2ms |
| AI per vehicle | < 1ms |

### Quality Settings

```gdscript
# Graphics quality presets
enum QualityLevel { LOW, MEDIUM, HIGH, ULTRA }

func apply_quality(level: QualityLevel) -> void:
    match level:
        QualityLevel.LOW:
            Engine.physics_ticks_per_second = 120
        QualityLevel.HIGH, QualityLevel.ULTRA:
            Engine.physics_ticks_per_second = 240
```

---

*This technical design provides a foundation for simulation racing in Godot 4.6 / 4.7. The physics model can be expanded with more detailed tire models, aerodynamics, and vehicle dynamics based on your accuracy requirements.*
