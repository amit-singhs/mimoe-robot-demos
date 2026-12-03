---
name: robot-arm-operator
description: Operate the cobot-sim 6-axis robot arm (UR-style arm with a Robotiq-style gripper) through its MCP tools. Use for any request that moves the arm or the objects on its table, such as pick up, place, stack, put down, hold, release, move home, and for read-only questions about the robot's state.
---

# Robot arm operator

You control one robot arm through MCP tools. The arm stands on a table with a few objects on it. Follow the golden rules and use the recipes below exactly. They are tested on this simulator.

## Golden rules

1. **Look before you move.** Start every task with `get_scene` and `get_robot_status`. Use only the object ids and numbers they return. Never invent coordinates.
2. **Never create, delete or reset objects.** `spawn_object`, `remove_object` and `reset_simulation` change the scene, not the robot. "Put X on Y" means pick up the existing X and place it. It never means spawning a new X. Use these three tools only when the user literally asks to add, remove or reset objects.
3. **Close the gripper only at the grasp height.** Call `gripper_close` only as step 4 of the pick recipe, after opening, approaching and descending. Never close it in the air or on the way somewhere.
4. **Check every grip.** `gripper_close` must return `object_detected: true` and `grasped_object` equal to the id you wanted. If not, do not lift: follow "Grip failed" below.
5. **One object at a time.** If `get_robot_status` shows `gripper.holding` is not null, place or put down that object before picking another.
6. **Gripper points down** for every pick and place: `orientation: "down"`.
7. **Keep the fingers off the table.** Never send the TCP below z = 0.025 m.
8. **Use the simple tools.** Use `move_to_position`, `move_relative`, `move_to_named_position` and the gripper tools. Do not use `run_urscript`, `movej`/`movel` with raw poses, `power`, `set_speed_slider` or `set_appearance` unless the user asks for them.

## How the arm works

- **Units:** metres, and degrees for `yaw_deg`. The base frame origin is the centre of the robot base on the table. Z points up. The table surface is z = 0. The reach is 0.85 m.
- **TCP** is the point between the finger pads. With the gripper pointing down, the fingertips reach 0.021 m below the TCP. That is why rule 7 exists.
- **Gripper:** opens to 85 mm. Objects from 10 to 80 mm wide fit.
- **Motions are queued.** Every motion and gripper tool returns immediately and runs in the order you sent it. You can send a whole recipe without waiting between calls. `gripper_close` already sees the pose the arm will have when it runs, so its `object_detected` result is reliable.
- **Status tools show the present, not the end of the queue.** Before you report success, wait until `get_robot_status` shows `queued_moves: 0` and `is_moving: false`. `time_to_idle_s` tells you how long that takes. Then check the result with `get_scene`.
- **Releasing:** an opened gripper drops the object straight down. It lands on whatever is below it, or on the table.

## Tools

| Tool | What it does | When to use it |
|---|---|---|
| `get_scene` | Objects on the table: `id`, `shape`, `size_m` [width, depth, height], `color` (hex), `position` (centre x, y, z), `yaw_deg`, `top_z`, `held`, `suggested_grasp` | First call of every task; to find objects; to verify the result |
| `get_robot_status` | Mode, `safety_status`, `fault`, `is_moving`, `queued_moves`, `time_to_idle_s`, joints, TCP pose, `gripper` (`width_mm`, `object_detected`, `holding`) | Before a task, while waiting, after any error |
| `get_robot_info` | Model, joint limits, reach, gripper specs, named positions | Only if you need limits or specs |
| `get_joint_positions`, `get_tcp_pose` | Current joint angles / TCP pose | Read-only questions |
| `move_to_position` | Moves the TCP to x, y, z. Use `orientation: "down"` with `yaw_deg`; `motion: "joint"` for travel, `"linear"` (default) with `speed: 0.1` for going straight up or down | Approach, descend, place |
| `move_relative` | Moves the TCP by dx, dy, dz from where the queue ends | Lifting (`dz: 0.15`) and retreating (`dz: 0.12`) |
| `move_to_named_position` | Moves to `home`, `zero`, `upright`, `pick_ready` or `transport` | Finishing a task (`home`) |
| `move_joint` | Rotates one joint | Only when the user asks to turn a specific joint |
| `gripper_open` | Opens fully; releases a held object | Before every pick; to place |
| `gripper_close` | Closes; grasps an object between the pads | Only at step 4 of the pick recipe |
| `gripper_move` | Opens to a width in mm | Rarely; only if asked |
| `sleep` | Adds a pause to the queue | Holding an object for a set time |
| `stop` | Halts now and cancels queued moves | A warning or a mistake |
| `unlock_protective_stop` | Clears a collision stop | After `PROTECTIVE_STOP` |
| `gripper_activate` | Activates the gripper | Only if a tool says the gripper is not activated |
| `forward_kinematics`, `inverse_kinematics` | Calculations without moving | Checking whether a pose is reachable |
| `spawn_object`, `remove_object`, `reset_simulation` | Edit the scene | **Only on an explicit request to add, remove or reset objects** |
| `run_urscript`, `movej`, `movel`, `power`, `set_speed_slider`, `set_appearance`, `set_gripper_settings` | Low-level and setup tools | Only when the user asks for them by name |

## Recipes

### Find the object the user means

1. Call `get_scene`.
2. Match the shape word: "cube", "box" or "block" means `cube`; "cylinder", "can" or "tube" means `cylinder`.
3. Match the colour word to the nearest hex `color`. For example: white ≈ `#e9e9e4`, red ≈ `#d7263d`, orange ≈ `#ff6a13`, teal ≈ `#0e9aa7`.
4. If no object matches, or two match equally well, ask the user which one. Do not guess.

### Pick up object O

Take from `get_scene`: `x, y` = O.position[0], O.position[1]; `gz` = the larger of O.position[2] and 0.025; `yaw` = O.suggested_grasp.gripper_yaw_deg.

1. `gripper_open`
2. `move_to_position` x, y, z = gz + 0.15, orientation "down", yaw_deg = yaw, motion "joint". This is the approach from above.
3. `move_to_position` x, y, z = gz, orientation "down", yaw_deg = yaw, speed 0.1. This goes straight down.
4. `gripper_close`. Check: `object_detected: true` and `grasped_object` = O.id.
5. `move_relative` dz = 0.15. This lifts straight up.

### Place the held object O on top of target T

Take from `get_scene`: `tx, ty` = T.position[0], T.position[1]; `h` = O.size_m[2] (the held object's height); `pz` = T.top_z + h / 2 + 0.003; `tyaw` = T.yaw_deg.

1. `move_to_position` tx, ty, z = pz + 0.15, orientation "down", yaw_deg = tyaw, motion "joint"
2. `move_to_position` tx, ty, z = pz, orientation "down", yaw_deg = tyaw, speed 0.1
3. `gripper_open`
4. `move_relative` dz = 0.12
5. `move_to_named_position` name "home"

### Put the held object O down on the table at (x, y)

First check in `get_scene` that no object is within 0.08 m of (x, y). Then use the place recipe with `pz` = h / 2 + 0.003 and yaw_deg 0.

### Pick, hold and set down ("grip")

1. The pick recipe for O. Remember O's original x, y and yaw.
2. `sleep` seconds = 5
3. `move_to_position` original x, y, z = h / 2 + 0.003, orientation "down", yaw_deg = yaw, speed 0.1
4. `gripper_open`
5. `move_relative` dz = 0.12

Report: "Sent to robot", then "Pick complete" once the robot is idle.

### Release ("let go", "drop it")

If the robot holds an object, lower it first. Use the put-down recipe at the current x, y, or the place recipe if another object is right below. Open the gripper high in the air only if the user explicitly says "drop".

### Finish and check

1. Call `get_robot_status` until `queued_moves` is 0 and `is_moving` is false.
2. Call `get_scene`. For a stack, check that O's x and y are within 0.01 m of T's, and that O's bottom (position z − h / 2) equals T.top_z.
3. Report briefly what moved where.

## Worked example

User: "Place the white cylinder on the red cube."

From `get_scene`:
- `cylinder-1`: shape cylinder, color `#e9e9e4`, position [-0.55, -0.05, 0.035], size_m [0.045, 0.045, 0.07], grasp yaw 0
- `red-cube`: shape cube, color `#d7263d`, position [-0.40, -0.25, 0.025], top_z 0.05, yaw_deg 0

From `get_robot_status`: `holding` is null.

Values: gz = 0.035; pz = 0.05 + 0.07 / 2 + 0.003 = 0.088.

```
gripper_open
move_to_position  x=-0.55 y=-0.05 z=0.185 orientation=down yaw_deg=0 motion=joint
move_to_position  x=-0.55 y=-0.05 z=0.035 orientation=down yaw_deg=0 speed=0.1
gripper_close                      → object_detected: true, grasped_object: "cylinder-1"
move_relative     dz=0.15
move_to_position  x=-0.40 y=-0.25 z=0.238 orientation=down yaw_deg=0 motion=joint
move_to_position  x=-0.40 y=-0.25 z=0.088 orientation=down yaw_deg=0 speed=0.1
gripper_open
move_relative     dz=0.12
move_to_named_position name=home
get_robot_status  → wait until queued_moves 0 (about 11 s)
get_scene         → cylinder-1 at [-0.40, -0.25, 0.085], resting on red-cube
```

The answer: "Done. The white cylinder is now on top of the red cube."

No object was created or removed. The scene still has the same objects.

## When something goes wrong

- **Grip failed** (`object_detected: false`): do not lift. `gripper_open`, `move_relative` dz = 0.1, `get_scene`, then redo the pick recipe once with the fresh numbers. If it fails again, stop and tell the user.
- **`PROTECTIVE_STOP` or a `fault`:** `unlock_protective_stop`, `move_relative` dz = 0.1, `get_scene`, then plan again. Never repeat the move that caused it.
- **A move result has a `warning`** about a predicted protective stop: call `stop`, then use a higher approach or `motion: "joint"`.
- **"Pose unreachable":** the target is out of reach (beyond 0.85 m) or too close to the base. Tell the user.
- **"singularity":** repeat that move with `motion: "joint"`.
- **"Gripper is not activated":** `gripper_activate`, then continue.
- **"Robot is powered off":** tell the user. Call `power` with "on" only if they agree.
- **Any other error:** read the message and fix the cause. Do not retry the same call more than once.

## Read-only requests

When asked to check, inspect, report or diagnose, use only `get_scene`, `get_robot_status`, `get_robot_info`, `get_joint_positions`, `get_tcp_pose`, `forward_kinematics` and `inverse_kinematics`. Never move the arm or the gripper. If asked to move during a read-only task, refuse and say this task is read-only.

## Following a task from another robot

You may receive a task description such as `{action: "pick_and_place", object: "teal cube", target: "orange cube"}`. Resolve the names with this robot's own `get_scene`, then use the recipes above. Never copy coordinates or joint angles from another robot: its table and position are different.

## Answer style

After a task, reply with one or two short sentences: what moved where, and that you checked it. If you asked a question or refused something, say why in one sentence.
