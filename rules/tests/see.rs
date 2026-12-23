use rig_rules::*;

fn turn(position: Position, phase: Phase) -> Input {
    Input::Turn(Turn {
        position,
        id: format!("turn-{position}"),
        phase,
    })
}
fn goal(updated: Time, sequence: u64, status: Goal) -> Input {
    Input::Goal(GoalChange {
        sequence,
        current: Some(GoalSnapshot { status, updated }),
    })
}
fn clear(sequence: u64) -> Input {
    Input::Goal(GoalChange {
        sequence,
        current: None,
    })
}
fn native(position: Position, daemon: u64, number: u64, status: Native) -> Input {
    Input::Native {
        position,
        id: RequestId { daemon, number },
        status,
    }
}
fn observe(version: u64, daemon: u64, watch: Watch) -> Input {
    Input::Observe(Observation {
        version,
        daemon,
        watch,
    })
}
fn running(position: Position) -> Input {
    turn(position, Phase::Running)
}
fn live() -> Rows {
    let mut rows = Rows::default();
    rows.decide(observe(1, 1, Watch::Current), 0);
    rows
}

#[test]
fn early_news_for_the_next_turn_cannot_change_this_one() {
    let mut r = live();
    r.decide(turn(1, Phase::Completed(10)), 10);
    r.decide(goal(1, 1, Goal::Active), 10);
    let before = r.view(10);
    r.decide(native(2, 1, 1, Native::Permission), 11);
    assert_eq!(r.view(11), before);
    r.decide(running(2), 12);
    assert_eq!(r.view(12).state, State::NeedsYou(Need::Permission));
}

fn attention(r: &Rows, now: Time) -> Attention {
    match r.view(now).state {
        State::CutOff(a) | State::Finished(a) => a,
        other => panic!("expected open stop, got {other:?}"),
    }
}

#[test]
fn no_turns_yet_is_off_the_dashboard() {
    let r = live();
    assert_eq!(r.view(1).state, State::NoTurns);
    assert_eq!(r.view(1).section, None);
}

#[test]
fn a_script_inside_a_turn_is_still_working() {
    let mut r = live();
    r.decide(running(1), 1);
    let v = r.view(RECENT);
    assert_eq!(v.state, State::Working(Work::Running));
    assert_eq!(v.section, Some(Section::Working));
}

#[test]
fn a_finish_while_rig_was_away_appears_once() {
    let mut r = live();
    r.decide(running(1), 1);
    let lost = observe(2, 1, Watch::NotWatching { since: 2 });
    r.decide(lost.clone(), 2);
    assert_eq!(r.view(3).watch, Watch::NotWatching { since: 2 });
    assert_eq!(r.view(3).state, State::Working(Work::Running));
    r.decide(observe(3, 1, Watch::CatchingUp), 5);
    assert_eq!(r.view(5).watch, Watch::CatchingUp);
    let end = turn(2, Phase::Completed(4));
    r.decide(end.clone(), 5);
    r.decide(observe(4, 1, Watch::Current), 5);
    for old in [running(1), running(2), end, lost] {
        assert_eq!(r.decide(old, 6), Reply::Unchanged);
    }
    assert_eq!(r.view(6).watch, Watch::Current);
    assert_eq!(attention(&r, 6).reason, Stop::Finished);
    assert_eq!(r.view(6).section, Some(Section::YourTurn));
}

#[test]
fn resume_all_includes_missing_end_times_but_excludes_escape() {
    let mut r = live();
    for (phase, reason, resume) in [
        (Phase::Abandoned, Stop::CutOff, true),
        (Phase::Interrupted(2), Stop::StoppedByYou, false),
        (Phase::UsageLimited, Stop::UsageLimited, true),
    ] {
        let pos = r.turn.as_ref().map_or(1, |t| t.position + 1);
        r.decide(turn(pos, phase), 10);
        assert_eq!(attention(&r, 10).reason, reason);
        assert_eq!(r.view(10).section, Some(Section::Interrupted));
        assert_eq!(r.view(10).resume_all(), resume);
    }
}

#[test]
fn a_local_error_is_a_finish_even_with_an_active_goal() {
    let mut r = live();
    r.decide(goal(1, 1, Goal::Active), 1);
    r.decide(turn(1, Phase::Failed(3)), 3);
    assert_eq!(attention(&r, 3).reason, Stop::Failed);
    assert_eq!(r.view(3).section, Some(Section::YourTurn));
}

#[test]
fn done_expires_from_the_dashboard_after_one_day_without_reopening() {
    let mut r = live();
    r.decide(turn(1, Phase::Abandoned), 3);
    let done = Input::Done(attention(&r, 3).position);
    assert_eq!(r.decide(done.clone(), 4), Reply::Changed);
    assert_eq!(r.decide(done, 5), Reply::Unchanged);
    assert!(!r.view(5).resume_all());
    assert_eq!(r.view(RECENT + 3).section, Some(Section::Done));
    assert_eq!(r.view(RECENT + 4).section, None);
    assert!(matches!(
        r.view(RECENT + 4).state,
        State::Done { at: 4, .. }
    ));
}

#[test]
fn an_old_done_cannot_hide_new_terminal_work() {
    let mut r = live();
    r.decide(turn(1, Phase::Completed(3)), 3);
    let done = Input::Done(attention(&r, 3).position);
    r.decide(done.clone(), 4);
    r.decide(running(2), 5);
    assert_eq!(r.view(5).state, State::Working(Work::Running));
    r.decide(turn(2, Phase::Completed(6)), 6);
    assert_eq!(r.decide(done, 7), Reply::Stale);
    assert_eq!(attention(&r, 7).position, 2);
}

#[test]
fn a_nonblocking_question_keeps_working_in_your_turn() {
    let mut r = live();
    r.decide(running(1), 1);
    for number in 1..=2 {
        r.decide(
            native(
                1,
                1,
                number,
                Native::Question {
                    count: 1,
                    blocking: false,
                },
            ),
            2,
        );
    }
    assert_eq!(r.view(2).questions, 2);
    assert_eq!(r.view(2).state, State::Working(Work::Running));
    assert_eq!(r.view(2).section, Some(Section::YourTurn));
    r.decide(native(1, 1, 1, Native::Resolved), 3);
    assert_eq!(r.view(3).questions, 1);
}

#[test]
fn permission_and_blocking_input_each_need_you() {
    let mut r = live();
    r.decide(running(1), 1);
    r.decide(
        native(
            1,
            1,
            1,
            Native::Question {
                count: 1,
                blocking: true,
            },
        ),
        2,
    );
    r.decide(native(1, 1, 2, Native::Permission), 2);
    assert_eq!(r.view(2).state, State::NeedsYou(Need::Permission));
    assert_eq!(r.view(2).permissions, 1);
    assert_eq!(r.view(2).questions, 1);
    r.decide(native(1, 1, 2, Native::Resolved), 3);
    assert_eq!(r.view(3).state, State::NeedsYou(Need::Answer));
    r.decide(turn(1, Phase::Completed(4)), 4);
    assert_eq!(r.view(4).questions, 0);
    assert_eq!(attention(&r, 4).reason, Stop::Finished);
}

#[test]
fn a_resolved_permission_stays_gone_until_a_new_daemon_reuses_the_number() {
    let mut r = live();
    r.decide(running(1), 1);
    let resolved = native(1, 1, 2, Native::Resolved);
    r.decide(resolved.clone(), 2);
    assert_eq!(
        r.decide(native(1, 1, 2, Native::Permission), 3),
        Reply::Unchanged
    );
    assert_eq!(r.view(3).permissions, 0);
    r.decide(observe(2, 2, Watch::Current), 4);
    r.decide(native(1, 2, 2, Native::Permission), 5);
    r.decide(resolved, 6);
    assert_eq!(r.view(6).permissions, 1);
    r.decide(observe(3, 3, Watch::CatchingUp), 7);
    assert_eq!(r.view(7).permissions, 0);
}

#[test]
fn rereading_an_active_goal_never_buys_another_minute() {
    let mut r = live();
    let active = goal(2, 1, Goal::Active);
    r.decide(active.clone(), 2);
    r.decide(turn(1, Phase::Completed(5)), 5);
    r.decide(active, GOAL_GAP);
    assert_eq!(
        r.view(GOAL_GAP + 4).state,
        State::Working(Work::WaitingForGoalTurn)
    );
    assert_eq!(attention(&r, GOAL_GAP + 5).reason, Stop::GoalStalled);
    r.decide(running(2), GOAL_GAP + 6);
    assert_eq!(r.view(GOAL_GAP + 6).state, State::Working(Work::Running));
}

#[test]
fn old_goal_news_cannot_undo_a_newer_pause_or_its_acknowledgement() {
    let mut r = live();
    r.decide(turn(1, Phase::Completed(5)), 5);
    r.decide(goal(1, 2, Goal::Paused), 6);
    let done = Input::Done(attention(&r, 6).position);
    r.decide(done.clone(), 6);
    r.decide(goal(1, 1, Goal::Active), 7);
    assert!(matches!(r.view(7).state, State::Done { .. }));
    r.decide(goal(8, 4, Goal::Paused), 8);
    assert_eq!(r.decide(done, 8), Reply::Unchanged);
    assert_eq!(r.view(8).goal, Some(Goal::Paused));
}

#[test]
fn goal_status_beside_a_turn_never_creates_a_stop_of_its_own() {
    for status in [
        Goal::Complete,
        Goal::Blocked,
        Goal::BudgetLimited,
        Goal::UsageLimited,
        Goal::Paused,
        Goal::Active,
    ] {
        let mut r = live();
        r.decide(goal(1, 1, status), 1);
        assert_eq!(r.view(RECENT).state, State::NoTurns);
        assert_eq!(r.view(RECENT).goal, Some(status));
        r.decide(turn(1, Phase::Completed(5)), 5);
        if status != Goal::Active {
            assert_eq!(attention(&r, 5).reason, Stop::Finished);
            assert!(!r.view(5).resume_all());
        }
    }
}

fn deliver(world: &mut [Rows], index: usize, fact: Input, now: Time) {
    let mut alone = world[index].clone();
    let before = alone.clone();
    let reply = alone.decide(fact.clone(), now);
    assert_eq!(world[index].decide(fact.clone(), now), reply);
    assert_eq!(world[index], alone);
    assert_eq!(reply == Reply::Changed, alone != before);
    assert_ne!(alone.decide(fact, now + 1), Reply::Changed);
    assert_eq!(world[index], alone);
    let v = alone.view(now);
    if alone.turn.is_some() {
        assert_ne!(v.state, State::NoTurns);
        assert!(v.section.is_some() || matches!(v.state, State::Done { .. }));
    }
    if v.questions + v.permissions > 0 {
        assert_eq!(v.section, Some(Section::YourTurn));
    }
    if let Some((a, _)) = alone.done {
        assert!(matches!(v.state, State::Done { position, .. } if position == a));
    }
}

// Generate chronological Codex facts first. Current goal reads may be many
// turns apart. A reconnect reads only the final goal, never old goal events.
fn history(rng: &mut fastrand::Rng, epoch: u64) -> Vec<Input> {
    let first = (epoch - 1) * 4 + 1;
    let mut facts = vec![
        observe(3 * epoch, epoch, Watch::NotWatching { since: first - 1 }),
        observe(3 * epoch + 1, epoch, Watch::CatchingUp),
    ];
    for pos in first..first + 4 {
        facts.push(running(pos));
        if pos == first {
            facts.push(goal(pos, pos, Goal::Active));
        } else if rng.u8(0..4) == 0 {
            let status = rng
                .choice([
                    Goal::Paused,
                    Goal::Complete,
                    Goal::Blocked,
                    Goal::UsageLimited,
                ])
                .unwrap();
            facts.push(goal(pos, pos, status));
        } else if rng.u8(0..8) == 0 {
            facts.push(clear(pos));
        }
        let open = pos == first + 3 && rng.bool();
        let request = if rng.bool() {
            Native::Permission
        } else {
            Native::Question {
                blocking: rng.bool(),
                count: rng.usize(1..=3),
            }
        };
        facts.push(native(pos, epoch, pos, request));
        if !open || rng.bool() {
            facts.push(native(pos, epoch, pos, Native::Resolved));
        }
        if !open {
            let phase = if pos == first + 3 {
                rng.choice([
                    Phase::Completed(pos),
                    Phase::Failed(pos),
                    Phase::Abandoned,
                    Phase::Interrupted(pos),
                ])
                .unwrap()
            } else {
                Phase::Completed(pos)
            };
            facts.push(turn(pos, phase));
        }
    }
    facts.push(observe(3 * epoch + 2, epoch, Watch::Current));
    facts
}

#[test]
#[expect(clippy::disallowed_macros, reason = "print the seed on test failure")]
fn live_and_recovered_conversations_agree_after_lost_late_and_repeated_news() {
    const SEED: u64 = 0x17_2026_1223;
    eprintln!("random lives seed {SEED:#x}");
    let mut rng = fastrand::Rng::with_seed(SEED);
    let mut live = vec![Rows::default(); 32];
    let mut recovered = live.clone();
    let mut previous = vec![vec![]; live.len()];
    for epoch in 1..=64 {
        let now = epoch * 4;
        let mut order: Vec<_> = (0..live.len()).collect();
        rng.shuffle(&mut order);
        for index in order {
            let mut facts = history(&mut rng, epoch);
            if let Some(t) = &live[index].turn
                && t.phase == Phase::Running
            {
                facts.insert(2, turn(t.position, Phase::Abandoned));
            }
            for fact in &facts {
                deliver(&mut live, index, fact.clone(), now);
                if rng.bool() {
                    deliver(&mut recovered, index, fact.clone(), now);
                }
            }
            // Core lost its connection and all volatile state. Only committed rows survive.
            let saved = core::mem::take(&mut recovered[index]);
            // A decision interrupted before commit is absent from the saved rows.
            let mut volatile = saved.clone();
            volatile.decide(facts.last().unwrap().clone(), now);
            recovered[index] = saved;
            // Terminal history lacks request events. Feed current native
            // requests and delayed live facts separately from completed turns.
            let mut readback: Vec<_> = facts
                .iter()
                .filter(|f| match f {
                    Input::Goal(_) => false,
                    Input::Native { position, .. } => *position == epoch * 4,
                    _ => true,
                })
                .cloned()
                .collect();
            readback.push(
                facts
                    .iter()
                    .rev()
                    .find(|f| matches!(f, Input::Goal(_)))
                    .unwrap()
                    .clone(),
            );
            readback.extend(previous[index].iter().cloned());
            rng.shuffle(&mut readback);
            for fact in readback {
                deliver(&mut recovered, index, fact, now);
            }
            assert_eq!(
                live[index], recovered[index],
                "epoch {epoch}, conversation {index}"
            );
            if rng.bool()
                && let State::CutOff(a) | State::Finished(a) = live[index].view(now).state
            {
                for world in [&mut live, &mut recovered] {
                    deliver(world, index, Input::Done(a.position), now);
                }
                facts.push(Input::Done(a.position));
            }
            previous[index] = facts;
        }
        assert_eq!(live, recovered);
    }
}

#[test]
fn an_unchanged_active_goal_continues_across_turns() {
    let mut r = live();
    r.decide(goal(2, 1, Goal::Active), 3);
    r.decide(turn(3, Phase::Completed(3)), 3);
    r.decide(running(4), 4);
    r.decide(turn(4, Phase::Completed(5)), 5);
    assert_eq!(r.view(5).state, State::Working(Work::WaitingForGoalTurn));
}

#[test]
fn an_old_pause_does_not_explain_a_new_turn() {
    let mut r = live();
    r.decide(goal(3, 1, Goal::Paused), 3);
    r.decide(turn(3, Phase::Completed(3)), 3);
    r.decide(running(4), 4);
    r.decide(turn(4, Phase::Completed(5)), 5);
    let before = r.view(5);
    assert_eq!(attention(&r, 5).reason, Stop::Finished);
    let mut fresh = live();
    fresh.decide(turn(4, Phase::Completed(5)), 6);
    fresh.decide(goal(3, 1, Goal::Paused), 6);
    assert_eq!(fresh, r);
    r.decide(goal(3, 1, Goal::Paused), 6);
    assert_eq!(r.view(6), before);
}

#[test]
fn a_delayed_same_second_pause_cannot_restore_a_cleared_goal() {
    let mut r = live();
    r.decide(turn(1, Phase::Completed(3)), 3);
    r.decide(goal(3, 1, Goal::Active), 3);
    r.decide(clear(3), 3);
    assert_eq!(r.decide(goal(3, 2, Goal::Paused), 4), Reply::Unchanged);
    assert_eq!(attention(&r, 4).reason, Stop::Finished);
}

#[test]
fn one_request_can_have_several_questions() {
    let mut r = live();
    r.decide(running(1), 1);
    r.decide(
        native(
            1,
            1,
            1,
            Native::Question {
                count: 3,
                blocking: false,
            },
        ),
        2,
    );
    assert_eq!(r.view(2).questions, 3);
}

fn acknowledged_finish(earlier: Option<Input>) -> Rows {
    let mut r = live();
    if let Some(input) = earlier {
        r.decide(input, 20);
    }
    r.decide(turn(30, Phase::Completed(40)), 40);
    r.decide(Input::Done(attention(&r, 41).position), 41);
    r
}

#[test]
fn a_late_null_goal_read_cannot_reopen_a_finish() {
    let mut r = acknowledged_finish(None);
    r.decide(clear(1), 42);
    assert!(matches!(r.view(42).state, State::Done { at: 41, .. }));
}

#[test]
fn clearing_an_unrelated_pause_preserves_done() {
    let mut r = acknowledged_finish(Some(goal(20, 1, Goal::Paused)));
    r.decide(clear(2), 42);
    assert!(matches!(r.view(42).state, State::Done { at: 41, .. }));
}

#[test]
fn delayed_goal_changes_before_a_manual_turn_leave_the_same_receipt_in_either_order() {
    let mut a = acknowledged_finish(None);
    let mut b = a.clone();
    let active = goal(10, 1, Goal::Active);
    let paused = goal(20, 2, Goal::Paused);
    a.decide(active.clone(), 42);
    assert!(matches!(a.view(42).state, State::Done { at: 41, .. }));
    a.decide(paused.clone(), 43);
    b.decide(paused, 42);
    b.decide(active, 43);
    assert_eq!(a, b);
    assert!(matches!(a.view(43).state, State::Done { at: 41, .. }));
    a.decide(goal(44, 3, Goal::Paused), 44);
    assert_eq!(a.view(44).goal, Some(Goal::Paused));
    assert!(matches!(a.view(44).state, State::Done { at: 41, .. }));
}

#[test]
fn a_pause_and_clear_after_done_never_require_another_click() {
    let mut r = acknowledged_finish(None);
    r.decide(goal(42, 1, Goal::Paused), 42);
    assert_eq!(r.decide(Input::Done(30), 43), Reply::Unchanged);
    r.decide(clear(2), 44);
    assert!(matches!(r.view(44).state, State::Done { at: 41, .. }));
}
