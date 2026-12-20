# PortalTab — Multi-Window Physics Handoff

PortalTab is a browser-based physics sandbox built with **Vanilla HTML, CSS, and JavaScript**. It allows balls to travel between separate browser windows positioned next to each other.

The project uses the **BroadcastChannel API** for peer discovery and communication, and Canvas for rendering the physics simulation.

It covers both challenge checkpoints:

- Physics simulation and multi-window peer discovery.
- Portal handoff, heartbeat monitoring, and connection recovery.

Additional features include multiple independent balls, vertical handoffs, and support for three or more connected windows.

## Features

- Real-time ball physics using `requestAnimationFrame`.
- Delta-time-based movement and gravity.
- Click-and-drag flick interaction.
- Automatic discovery of neighbouring browser windows.
- Desktop-coordinate mapping between windows.
- Left, right, top, and bottom portal handoffs.
- Preservation of ball position, velocity, and direction during transfers.
- Multiple independent balls per window.
- Unique ball IDs and handoff nonces.
- Duplicate handoff prevention.
- Heartbeat-based peer detection.
- Automatic portal deactivation when a peer disconnects.
- Active portal edge glow.
- Reset / Spawn Ball button.
- Keyboard shortcut: `Space` to spawn a ball.
- Support for three or more connected windows.

## Technologies Used

| Technology | Purpose |
|---|---|
| HTML5 | Application structure |
| CSS3 | Interface and portal effects |
| JavaScript | Physics and communication logic |
| Canvas API | Ball and trail rendering |
| BroadcastChannel API | Communication between browser windows |
| requestAnimationFrame | Animation loop |

No external frameworks or physics engines are used.

## Requirements Coverage

| Challenge requirement | Implementation |
|---|---|
| Peer discovery | `HELLO`, `HELLO_ACK`, and `notePeer()` |
| Window identification | Unique window ID |
| Canvas rendering | `render()` |
| Window HUD | `updateHud()` |
| Delta-time physics | `loop()` and `stepBall()` |
| Click-and-flick interaction | `onPointerDown()` and `onPointerUp()` |
| Desktop-coordinate mapping | `getWindowBounds()` |
| Periodic bounds updates | Heartbeat and resize handling |
| Horizontal portal detection | `portalSidesFor()` and `recomputePortals()` |
| Vertical portal detection | `portalSidesFor()` and `recomputePortals()` |
| Position and velocity preservation | `attemptHandoff()` and `receiveHandoff()` |
| Portal edge glow | `drawPortalGuides()` and CSS portal states |
| Peer timeout | `getFreshPeers()` |
| Spawn / reset control | `spawnBall()` |
| Duplicate prevention | `pendingHandoffs`, `seenHandoffs`, and ball IDs |
| Clean teardown | `teardown()` |

## Project Structure

```text
PortalTab/
│
├── index.html
├── styles.css
├── portal-tab.js
├── README.md
│
└── screenshots/
    ├── portal-connected.png
    └── portal-pair.png
```

## Setup and Execution

BroadcastChannel communication requires all windows to use the same origin. Therefore, run the project through a local HTTP server instead of opening the HTML file directly.

### 1. Start the local server

Open a terminal inside the project folder:

```bash
cd D:\PortalTab
python -m http.server 8000
```

### 2. Open the application

Open the following URL in two or more separate browser windows:

```text
http://localhost:8000/
```

### 3. Position the windows

- Place the windows side by side or above and below each other.
- Keep their shared edges close enough for portal detection.
- Wait for the HUD to identify the connected portal edges.

### 4. Interact with the simulation

- Drag a ball and release it to flick it.
- Click an empty area to spawn another ball.
- Use the **Reset / Spawn Ball** button to add a ball.
- Press `Space` to spawn another ball.
- Move balls through active portal edges to transfer them between windows.

### 5. Test multiple windows

Arrange three or more windows in a chain or grid to test multi-window communication.

When a peer window closes, the remaining windows detect the disconnection and deactivate the corresponding portal edge.

## Screenshots

**Connected windows with active portal edges:**

![Connected windows with active portal edges](screenshots/portal-connected.png)

**Ball transferred while another ball remains in the destination window:**

![Multiple balls after a successful handoff](screenshots/portal-pair.png)

## Design and Implementation

### 1. Multi-ball architecture

The application maintains a `balls` Map keyed by a unique ID for every ball.

Each ball has its own position, velocity, radius, and trail. This ensures that receiving a ball from another window does not overwrite an existing ball.

A separate `pendingHandoffs` Map tracks balls currently being transferred.

### 2. Physics simulation

`stepBall(ball, dt)` independently handles:

- Gravity.
- Position updates.
- Wall collisions.
- Portal-edge detection.
- Handoff initiation.

The simulation uses delta time to maintain consistent movement across different frame rates.

### 3. Peer discovery

Each window generates a unique ID and announces itself through the BroadcastChannel.

The application exchanges window-bound information and identifies neighbouring windows based on their desktop positions and shared-edge overlap.

### 4. Portal handoff

When a ball reaches an active portal edge, `attemptHandoff()` creates a transfer request.

The receiver processes the request through `receiveHandoff()`, converts the desktop coordinates into its own local coordinates, creates the incoming ball, and acknowledges the transfer.

### 5. Duplicate prevention

Each transfer uses:

- A stable `ballId`.
- A unique `nonce`.
- A sender-side pending handoff lock.
- Receiver-side duplicate tracking.

The sender prevents repeated handoff attempts while a transfer is pending. The receiver checks the nonce and ball ID before creating an incoming ball.

### 6. Connection recovery

Heartbeats are sent every 500 milliseconds.

A peer is considered stale after 1500 milliseconds without an update. When a window closes cleanly, it also sends a `BYE` message during teardown.

## Question 01 — What exact values cross the channel, and where is Y adjusted?

When a ball reaches an active portal edge, `attemptHandoff()` sends a handoff packet through the BroadcastChannel.

The handoff packet contains:

| Field | Meaning |
|---|---|
| `type` | Message type: `handoff` |
| `from` | Sender window ID |
| `to` | Destination window ID |
| `nonce` | Unique identifier for this transfer |
| `ballId` | ID of the ball being transferred |
| `side` | Exit edge: `right`, `left`, `top`, or `bottom` |
| `screenX` | Ball's desktop-space horizontal coordinate |
| `screenY` | Ball's desktop-space vertical coordinate |
| `vx` | Horizontal velocity |
| `vy` | Vertical velocity |
| `radius` | Ball radius |
| `bounds` | Sender window's bounds snapshot |
| `sentAt` | Message timestamp |

The sender calculates desktop coordinates using:

```js
screenX = bounds.x + nextX;
screenY = bounds.y + nextY;
```

The receiver converts these coordinates into its local coordinate system inside `receiveHandoff()`:

```js
const currentBounds = getWindowBounds();

const localX = clamp(
  msg.screenX - currentBounds.x,
  radius,
  currentBounds.width - radius
);

const localY = clamp(
  msg.screenY - currentBounds.y,
  radius,
  currentBounds.height - radius
);
```

### Example: Window B is 20 pixels lower than Window A

Assume:

```text
Window A desktop Y = 180
Window B desktop Y = 200

Ball desktop Y = 768.64225
```

In Window A:

```text
localY = 768.64225 - 180
       = 588.64225
```

In Window B:

```text
localY = 768.64225 - 200
       = 568.64225
```

The received ball's local Y coordinate is therefore 20 pixels smaller because Window B starts 20 pixels lower on the desktop.

This coordinate conversion preserves the ball's physical desktop position across the window boundary.

The same subtraction is applied to the X coordinate. The browser chrome offset is accounted for in `getWindowBounds()`.

## Question 02 — At what exact frame does handoff happen, and how are duplicate messages and balls prevented?

The handoff happens during the animation frame in which the ball's predicted center position reaches an active portal edge.

The sequence is:

1. `loop()` calculates the elapsed frame time (`dt`).
2. It calls `stepBall(ball, dt)` for each ball that does not already have a pending handoff.
3. `stepBall()` calculates the next position using the ball's velocity and elapsed time.
4. It checks whether the ball crosses an active portal edge.
5. When the ball reaches the edge, `stepBall()` calls `attemptHandoff()`.
6. `attemptHandoff()` creates a pending handoff lock keyed by the ball's ID before sending the message.
7. Subsequent animation frames skip only that ball while its transfer is pending. Other balls continue moving normally.
8. The receiving window validates the destination, edge, ball ID, and nonce.
9. The receiver creates the incoming ball and sends an acknowledgement.
10. The sender removes only the transferred ball after receiving the matching acknowledgement.

### How duplicate transfers are prevented

The sender uses `pendingHandoffs` to prevent the same ball from initiating repeated transfers while an acknowledgement is pending.

The receiver uses `seenHandoffs` and `balls.has(msg.ballId)` to avoid creating the same incoming ball more than once.

A duplicate handoff request can be acknowledged without creating another ball.

### What happens if an acknowledgement is not received?

The sender waits for the acknowledgement timeout.

If the timeout expires, `resolveHandoffTimeout()` sends a cancellation message and restores the affected ball. The recovery logic operates on the specific ball ID and nonce, leaving unrelated balls untouched.

## Verification

| Test | Expected result |
|---|---|
| Peer discovery | Two windows identify each other |
| Basic transfer | Ball moves from Window A to Window B |
| Reverse transfer | Ball moves from Window B to Window A |
| Resident ball preservation | Existing balls remain visible during incoming transfers |
| Multiple balls | Multiple balls move independently |
| Repeated transfers | No unintended duplicate balls |
| Simultaneous transfers | Independent transfers complete correctly |
| Peer disconnection | Portal deactivates after the peer timeout |
| Vertical handoff | Balls transfer through top and bottom edges |
| Multiple windows | Three or more windows can communicate |
| Teardown | No console errors during normal window closure |

## Limitations

- Balls do not collide with each other and may overlap visually.
- BroadcastChannel communication requires the same origin and browser profile.
- Browser window-coordinate calculations can vary slightly depending on browser chrome and operating-system window positioning.
- Live deployment must be completed separately.

## Live Demo

**Live Website:** Add your deployed URL here.

## Author

Developed using Vanilla JavaScript, HTML, CSS, Canvas, and the BroadcastChannel API for Script Wars 2026.