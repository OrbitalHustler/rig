use rig_rules::*;

fn id(n: u64) -> TurnId {
    TurnId::from_u128((u128::from(n) << 80) | (7 << 76) | (2 << 62))
}
fn turn(n: u64, phase: Phase) -> Snapshot {
    Snapshot {
        turn: Some(Turn { id: id(n), phase }),
        goal: None,
    }
}
fn active(since: Time) -> Option<GoalSnapshot> {
    Some(GoalSnapshot {
        status: Goal::Active,
        updated: since,
    })
}
fn seen(snapshot: Snapshot) -> Rows {
    let mut r = Rows::default();
    r.decide(Input::Read(Snapshot::default()), 0);
    r.decide(Input::Read(snapshot), 10);
    r.decide(Input::Observe(Watch::Current), 10);
    r
}
fn attention(r: &Rows, now: Time) -> Attention {
    match r.view(now).state {
        State::CutOff(a) | State::Finished(a) => a,
        other => panic!("expected stop, got {other:?}"),
    }
}

#[test]
fn a_goal_without_a_turn_is_off_the_dashboard() {
    let r = seen(Snapshot {
        turn: None,
        goal: active(1),
    });
    assert_eq!(r.view(RECENT).state, State::NoTurns);
    assert_eq!(r.view(RECENT).section, None);
}

#[test]
fn a_running_script_is_working() {
    let v = seen(turn(1, Phase::Running(None))).view(RECENT);
    assert_eq!(v.state, State::Working(Work::Running));
    assert_eq!(v.section, Some(Section::Working));
}

#[test]
fn a_turn_ending_while_disconnected_shows_once() {
    let mut r = seen(turn(1, Phase::Running(None)));
    let lost = Watch::NotWatching { since: 11 };
    r.decide(Input::Observe(lost), 11);
    assert_eq!(r.view(15).watch, lost);
    assert_eq!(r.view(15).state, State::Working(Work::Running));
    r.decide(Input::Observe(Watch::CatchingUp), 16);
    let end = Input::Read(turn(3, Phase::Completed(14)));
    assert_eq!(r.decide(end, 16), Reply::Changed);
    r.decide(Input::Observe(Watch::Current), 16);
    assert_eq!(r.decide(end, 17), Reply::Unchanged);
    assert_eq!(attention(&r, 17).reason, Stop::Finished);
    assert_eq!(r.view(17).section, Some(Section::YourTurn));
    assert_eq!(r.view(17).watch, Watch::Current);
}

#[test]
fn resume_all_includes_missing_end_times_but_excludes_escape() {
    for (phase, reason, resume) in [
        (Phase::Abandoned, Stop::CutOff, true),
        (Phase::Interrupted(2), Stop::StoppedByYou, false),
        (Phase::UsageLimited, Stop::UsageLimited, true),
    ] {
        let r = seen(turn(1, phase));
        assert_eq!(attention(&r, 10).reason, reason);
        assert_eq!(r.view(10).section, Some(Section::Interrupted));
        assert_eq!(r.view(10).resume_all(), resume);
    }
}

#[test]
fn a_local_failure_finishes_even_with_an_active_goal() {
    let mut snapshot = turn(1, Phase::Failed(5));
    snapshot.goal = active(1);
    let r = seen(snapshot);
    assert_eq!(attention(&r, 10).reason, Stop::Failed);
    assert_eq!(r.view(10).section, Some(Section::YourTurn));
}

#[test]
fn done_leaves_the_dashboard_after_one_day_without_reopening() {
    let mut r = seen(turn(1, Phase::Abandoned));
    assert_eq!(r.decide(Input::Done(id(1)), 11), Reply::Changed);
    assert_eq!(r.decide(Input::Done(id(1)), 12), Reply::Unchanged);
    assert!(!r.view(13).resume_all());
    assert_eq!(r.view(RECENT + 10).section, Some(Section::Done));
    assert_eq!(r.view(RECENT + 11).section, None);
    assert!(matches!(
        r.view(RECENT + 11).state,
        State::Done { at: 11, .. }
    ));
}

#[test]
fn an_old_done_cannot_hide_a_replacement_turn() {
    let mut r = seen(turn(1, Phase::Completed(3)));
    r.decide(Input::Done(id(1)), 11);
    r.decide(Input::Read(turn(3, Phase::Running(None))), 12);
    assert_eq!(r.view(12).state, State::Working(Work::Running));
    r.decide(Input::Read(turn(3, Phase::Completed(13))), 13);
    assert_eq!(r.decide(Input::Done(id(1)), 14), Reply::Stale);
    assert_eq!(attention(&r, 14).turn_id, id(3));
}

#[test]
fn approval_or_input_needs_you_until_the_terminal_answers() {
    for need in [Need::Permission, Need::Answer] {
        let mut r = seen(turn(1, Phase::Running(Some(need))));
        assert_eq!(r.view(10).state, State::NeedsYou(need));
        assert_eq!(r.view(10).section, Some(Section::YourTurn));
        assert_eq!(r.decide(Input::Done(id(1)), 10), Reply::Stale);
        r.decide(Input::Read(turn(1, Phase::Running(None))), 11);
        assert_eq!(r.view(11).state, State::Working(Work::Running));
    }
}

#[test]
fn an_unchanged_goal_continues_across_turns_without_extending_the_deadline_on_replay() {
    let mut r = Rows::default();
    for i in 1..=4 {
        let mut snapshot = turn(i, Phase::Completed(i));
        snapshot.goal = active(1);
        r.decide(Input::Read(snapshot), i);
        assert_eq!(r.view(i).state, State::Working(Work::WaitingForGoalTurn));
    }
    r.decide(Input::Read(r.latest()), GOAL_GAP);
    assert_eq!(
        r.view(GOAL_GAP + 3).state,
        State::Working(Work::WaitingForGoalTurn)
    );
    assert_eq!(attention(&r, GOAL_GAP + 4).reason, Stop::GoalStalled);
}

#[test]
fn a_goal_change_or_clear_never_undoes_done() {
    let mut snapshot = turn(1, Phase::Completed(5));
    let mut r = seen(snapshot);
    r.decide(Input::Done(id(1)), 11);
    for status in [
        Goal::Paused,
        Goal::Active,
        Goal::Complete,
        Goal::BudgetLimited,
        Goal::UsageLimited,
        Goal::Blocked,
    ] {
        snapshot.goal = Some(GoalSnapshot {
            status,
            updated: 12,
        });
        r.decide(Input::Read(snapshot), 12);
        assert_eq!(r.view(12).goal, Some(status));
        assert_eq!(
            r.view(12).state,
            State::Done {
                turn_id: id(1),
                at: 11
            }
        );
        snapshot.goal = None;
        r.decide(Input::Read(snapshot), 13);
        assert_eq!(
            r.view(13).state,
            State::Done {
                turn_id: id(1),
                at: 11
            }
        );
    }
}

fn deliver(world: &mut [Rows], i: usize, input: Input, now: Time) {
    let mut isolated = world[i].clone();
    let before = isolated.clone();
    let reply = isolated.decide(input, now);
    assert_eq!(reply, world[i].decide(input, now));
    assert_eq!(reply == Reply::Changed, isolated != before);
    assert_ne!(isolated.decide(input, now), Reply::Changed);
    assert_eq!(world[i], isolated);
    let v = isolated.view(now);
    if isolated.latest().turn.is_some() {
        assert_ne!(v.state, State::NoTurns);
        assert!(v.section.is_some() || matches!(v.state, State::Done { .. }));
    }
}

#[test]
#[expect(clippy::disallowed_macros, reason = "print the seed on test failure")]
fn shuffled_notifications_and_readback_reach_the_same_rows() {
    const SEED: u64 = 0x17_2026_1223;
    eprintln!("seed {SEED:#x}");
    let mut rng = fastrand::Rng::with_seed(SEED);
    let mut live = vec![seen(Snapshot::default()); 32];
    // Some imports begin with a provisional cut. Only the live observer
    // necessarily sees the running correction before the final read.
    for (i, row) in live.iter_mut().enumerate() {
        if rng.bool() {
            let n = i as u64 + 1000;
            *row = Rows::default();
            row.decide(Input::Read(turn(n, Phase::Abandoned)), 1);
            let mut away = row.clone();
            row.decide(Input::Read(turn(n, Phase::Running(None))), 2);
            let end = rng
                .choice([Phase::Completed(3), Phase::Failed(3), Phase::Interrupted(3)])
                .unwrap();
            let read = Input::Read(turn(n, end));
            row.decide(read, 3);
            away.decide(read, 3);
            assert_eq!(away, *row);
            row.decide(Input::Observe(Watch::Current), 3);
        }
    }
    let mut recovered = live.clone();
    let mut source = vec![Snapshot::default(); live.len()];
    for epoch in 1..=64 {
        let now = epoch * 10;
        let mut late = Vec::new();
        for (i, s) in source.iter_mut().enumerate() {
            deliver(
                &mut recovered,
                i,
                Input::Observe(Watch::NotWatching { since: now }),
                now,
            );
            for n in now..now + 4 {
                if rng.bool() {
                    s.goal = active(n);
                }
                for phase in [
                    Phase::Running(None),
                    Phase::Running(Some(Need::Permission)),
                    Phase::Running(None),
                    rng.choice([
                        Phase::Completed(n),
                        Phase::Failed(n),
                        Phase::Interrupted(n),
                        Phase::Abandoned,
                    ])
                    .unwrap(),
                ] {
                    s.turn = Some(Turn { id: id(n), phase });
                    deliver(&mut live, i, Input::Read(*s), n);
                    if rng.bool() {
                        deliver(&mut recovered, i, Input::Read(*s), n);
                    }
                    if rng.bool() {
                        late.push(i);
                    }
                }
                if rng.bool() {
                    s.goal = rng
                        .choice([
                            None,
                            Some(GoalSnapshot {
                                status: Goal::Paused,
                                updated: n,
                            }),
                        ])
                        .unwrap();
                    deliver(&mut live, i, Input::Read(*s), n);
                }
            }
            deliver(&mut live, i, Input::Observe(Watch::Current), now + 4);
        }
        let mut order: Vec<_> = (0..live.len()).collect();
        rng.shuffle(&mut order);
        for i in order {
            deliver(
                &mut recovered,
                i,
                Input::Observe(Watch::CatchingUp),
                now + 4,
            );
            deliver(&mut recovered, i, Input::Read(source[i]), now + 4);
            deliver(&mut recovered, i, Input::Observe(Watch::Current), now + 4);
        }
        rng.shuffle(&mut late);
        for i in late {
            // Only the thread identity survives delay. Read its current values.
            deliver(&mut recovered, i, Input::Read(source[i]), now + 5);
        }
        assert_eq!(live, recovered);
        for (i, s) in source.iter().enumerate() {
            if rng.bool() {
                for world in [&mut live, &mut recovered] {
                    deliver(world, i, Input::Done(s.turn.unwrap().id), now + 6);
                }
            }
        }
    }
}

#[test]
fn a_provisional_cut_is_corrected_when_the_same_turn_starts() {
    let mut rows = seen(turn(1, Phase::Abandoned));
    rows.decide(Input::Done(id(1)), 11);
    rows.decide(Input::Read(turn(1, Phase::Running(None))), 12);
    assert_eq!(rows.view(12).state, State::Working(Work::Running));
}

#[test]
fn a_revert_while_away_matches_readback_even_when_history_is_empty() {
    for mut current in [turn(1, Phase::Completed(5)), Snapshot::default()] {
        current.goal = Some(GoalSnapshot {
            status: Goal::Paused,
            updated: 30,
        });
        let mut warm = seen(turn(2, Phase::Completed(10)));
        warm.decide(Input::Done(id(2)), 11);
        warm.decide(Input::Read(current), 31);
        assert_eq!(warm, seen(current));
    }
}

#[test]
fn first_read_is_history_except_for_live_work() {
    for phase in [
        Phase::Running(None),
        Phase::Running(Some(Need::Permission)),
        Phase::Running(Some(Need::Answer)),
        Phase::Completed(10),
    ] {
        let mut r = Rows::default();
        r.decide(Input::Observe(Watch::Current), 10);
        let mut s = turn(1, phase);
        s.goal = active(10);
        r.decide(Input::Read(s), 10);
        assert_eq!(r.view(10), seen(s).view(10));
        if matches!(phase, Phase::Running(_)) {
            r.decide(Input::Read(turn(1, Phase::Completed(11))), 11);
            assert_eq!(attention(&r, 11).reason, Stop::Finished);
        } else {
            assert_eq!(attention(&r, 10 + GOAL_GAP).reason, Stop::GoalStalled);
        }
    }
    let mut r = Rows::default();
    assert_eq!(
        r.decide(Input::Read(Snapshot::default()), 1),
        Reply::Changed
    );
    r.decide(Input::Read(turn(1, Phase::Completed(2))), 2);
    assert_eq!(attention(&r, 2).reason, Stop::Finished);
}

#[test]
fn an_imported_provisional_cut_can_still_start_and_finish() {
    let mut rows = Rows::default();
    rows.decide(Input::Read(turn(1, Phase::Abandoned)), 10);
    assert_eq!(rows.view(10).state, State::Settled);
    rows.decide(Input::Read(turn(1, Phase::Running(None))), 11);
    rows.decide(Input::Read(turn(1, Phase::Completed(12))), 12);
    assert_eq!(attention(&rows, 12).reason, Stop::Finished);
}

#[test]
fn an_imported_cut_can_finish_while_rig_is_away() {
    let mut r = Rows::default();
    let cut = Input::Read(turn(1, Phase::Abandoned));
    r.decide(cut, 1);
    assert_eq!(r.decide(cut, 2), Reply::Unchanged);
    assert_eq!(r.view(2).state, State::Settled);
    r.decide(Input::Read(turn(1, Phase::Completed(3))), 3);
    assert_eq!(attention(&r, 3).reason, Stop::Finished);
}

#[test]
fn a_new_goal_gap_revives_a_settled_completion() {
    let mut rows = Rows::default();
    let mut s = turn(1, Phase::Completed(1));
    rows.decide(Input::Read(s), 100);
    s.goal = active(101);
    rows.decide(Input::Read(s), 101);
    assert_eq!(attention(&rows, 101 + GOAL_GAP).reason, Stop::GoalStalled);
}
