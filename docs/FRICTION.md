# Friction observed while using Rig

Keep concrete examples of where using Rig costs attention or effort. This log helps us [refine the vision](VISION.md) through use. Adding an observation creates no implementation commitment.

For each example, record what you were trying to do, what you had to do instead and what it cost you. Add repeat occurrences to the same entry. Keep private work details out of the log.

At milestone close, revisit the examples. Which ones still happen? What is the smallest change worth trying? After trying it, record whether it helped. Move agreed work into the [roadmap](PLAN.md).

## Observations

- Two conversations on one page showed the same page title and different numbers in Herdr. Finding the right terminal required checking Rig. The isolated sidebar now shows saved names and collapsible groups. Check the result during everyday use after a deliberate switchover.
- A page created outside the desktop stayed invisible until restart. The desktop now refreshes the tree and preserves unsaved edits. Check responsiveness on a larger working profile.
- Transient read failures stopped foreground watchers while workers were still running. Checking progress required matching each assignment against conversation history by hand. Saved waits and an optional executor now recover completed tasks offline. A missing receipt still requires checking delivery evidence before retrying.
