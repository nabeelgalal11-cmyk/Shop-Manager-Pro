---
name: Oil-change reminder scope
description: User chose saved oil-change due details and a manual printing reminder instead of printer integration.
---

Store the next service due date and odometer miles after an oil change, and show a red reminder to print the oil-change label.

**Why:** The user explicitly dropped the NIIMBOT B1 connection request in favor of saving and displaying these details.

**How to apply:** Keep this workflow independent of Bluetooth or printer SDKs. Do not revive direct-printer integration unless the user asks for it again.
