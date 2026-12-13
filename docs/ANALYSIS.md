# What must remain true?

An invariant is a promise that holds across every allowed operation. State it in terms someone could observe. For example, a checksum can show that two copies match. It cannot establish that the original was complete.

The developer and the independent behavior reviewer each read this whole guide and derive their own answers from the user goal. Share the questions. Keep the answers separate until review.

## Look for counterexamples

Scan every category. For each relevant example, identify why the failure is possible and construct a different scenario in the system under consideration. Look for risks the examples miss. Pursue those that could change the design or reveal a material failure.

| Category | Question | Example from another domain |
| --- | --- | --- |
| Ownership and containment | What can each actor affect, including indirect effects? | Two articles share a photo. An editor deletes one article and its attachments. Can readers still see the photo in the other? |
| Authority and identity | Which actor, object and version does a decision authorize? | A buyer changes a purchase order after a manager approves it. Which amount may accounting pay? |
| Lifecycle and concurrency | When does an operation lose the right to affect the result? | A search for a city finishes after a newer search for a street. Which results should the map display? |
| Delivery and recovery | What can someone infer when confirmation never arrives? | A ticket machine takes payment but loses its connection before printing. How can the traveler recover a ticket without paying twice? |
| Presentation and history | Does the visible result still agree with what happened? | A parcel is delivered and later returned. Can the customer distinguish its current location from the delivery record? |
| Capacity and isolation | What bounds resource use and limits the impact on unrelated work? | A slow subscriber falls behind a broadcast. What happens to memory and delivery to other subscribers? |

For each material guarantee, identify the actors and starting state, the shortest sequence that could violate it, and the observable result that would distinguish success from failure. Include an ordinary allowed case so a design cannot pass by refusing everything. Label assumptions and unresolved product choices explicitly.

## Extend the analysis

When a failure exposes a missing category, add a reusable question and a concrete analogy from a different domain. Keep product decisions in the architecture map, actual incidents in the roadmap and reproductions in regression tests. Both roles consume the complete table without maintaining their own lists.
