use rig_rules::dashboard::{
    Action, Details,
    Placement::{self, *},
    Status,
};
use rig_rules::{team::*, *};
use std::collections::{BTreeMap, BTreeSet};

type Expected = (Id, Placement, Status, Option<Action>);
fn dashboard(t: &Team, now: Time, expected: &[Expected]) {
    let rows = t.dashboard(now, |_| Details::default());
    assert_eq!(
        rows.iter()
            .map(|r| (r.id.parse::<Id>().unwrap(), r.section, r.reason, r.action))
            .collect::<Vec<_>>(),
        expected
    );
}
fn stop(i: Id, reason: Stop) -> Expected {
    (i, YourTurn, Status::Stop(reason), Some(Action::Done))
}
fn pending(i: Id) -> Expected {
    (i, Working, Status::Pending, None)
}
fn held(i: Id, reason: Stop) -> Expected {
    (i, Interrupted, Status::Stop(reason), Some(Action::Done))
}

fn id(n: u64) -> TurnId {
    TurnId::from_u128((u128::from(n) << 80) | (7 << 76) | (2 << 62))
}
fn setup(n: Id) -> Team {
    let mut t = Team::default();
    for i in 1..=n {
        let rows = &mut t.chats.entry(i).or_default().see;
        rows.watch = Watch::Current;
        rows.decide(Input::Read(Snapshot::default()), 0);
    }
    t
}
fn read(t: &mut Team, i: Id, n: u64, phase: Phase) {
    t.chats.get_mut(&i).unwrap().see.decide(
        Input::Read(Snapshot {
            turn: Some(Turn { id: id(n), phase }),
            goal: None,
        }),
        n,
    );
    t.settle(n);
}
#[test]
fn s1_adoption_preserves_work_and_rejects_circles() {
    let mut t = setup(3);
    read(&mut t, 3, 1, Phase::Running(None));
    let before = t.chats[&3].see.clone();
    t.report_to(3, Some(2), false).unwrap();
    t.report_to(2, Some(1), false).unwrap();
    assert_eq!(t.report_to(3, Some(1), false), Err(Refusal::NeedsConsent));
    assert_eq!(t.report_to(1, Some(3), true), Err(Refusal::Cycle(1)));
    assert_eq!(t.chats[&3].see, before);
    dashboard(&t, 1, &[(3, Working, Status::Working, None)]);
}
#[test]
fn s2_s12_busy_worker_gets_one_batch_user_first() {
    let mut t = setup(2);
    read(&mut t, 2, 1, Phase::Running(None));
    t.send(1, Some(1), Some(2), "pilot".into(), 1).unwrap();
    t.send(2, None, Some(2), "user".into(), 2).unwrap();
    assert!(t.wake(2, 2).is_empty());
    read(&mut t, 2, 3, Phase::Completed(3));
    assert_eq!(
        t.wake(2, 3),
        [
            Cause::Message(2),
            Cause::Reminder(2, id(3)),
            Cause::Message(1)
        ]
    );
    assert_eq!(t.cards[&Cause::Message(1)].at, 1);
    dashboard(&t, 3, &[pending(2)]);
}
#[test]
fn s4_question_goes_straight_to_the_user() {
    let mut t = setup(2);
    t.report_to(2, Some(1), false).unwrap();
    read(&mut t, 2, 1, Phase::Running(None));
    t.ask(2, 1, day(), 1).unwrap();
    assert_eq!(t.inbox(None).count(), 1);
    assert_eq!(
        t.close(Some(1), Cause::Message(1), "ok".into(), 2),
        Err(Refusal::NotHolder)
    );
    dashboard(&t, 2, &[(2, YourTurn, Status::Answer, None)]);
    read(&mut t, 2, 1, Phase::Running(Some(Need::Permission)));
    dashboard(&t, 2, &[(2, YourTurn, Status::Permission, None)]);
    assert_eq!(
        t.dashboard(2, |_| Details::default())[0].mail,
        [Status::Answer]
    );
}
#[test]
fn s7_s11_direct_messages_do_not_divert_the_result() {
    let mut t = setup(3);
    t.report_to(3, Some(2), false).unwrap();
    t.report_to(2, Some(1), false).unwrap();
    t.send(1, None, Some(3), "question".into(), 1).unwrap();
    t.close(Some(3), Cause::Message(1), "answered".into(), 2)
        .unwrap();
    for _ in 0..2 {
        read(&mut t, 3, 3, Phase::Completed(3));
    }
    assert_eq!(t.wake(2, 3), [Cause::Result(3, id(3))]);
    assert_eq!(t.inbox(None).count(), 0);
    dashboard(
        &t,
        3,
        &[pending(2), (3, Member, Status::Stop(Stop::Finished), None)],
    );
}
#[test]
fn s13_only_the_five_pilots_report_to_you() {
    let mut t = setup(20);
    for i in 1..=20 {
        if i > 5 {
            t.report_to(i, Some((i - 1) % 5 + 1), false).unwrap();
        }
        read(&mut t, i, i, Phase::Failed(i));
    }
    assert_eq!(t.inbox(None).count(), 5);
    let expected: Vec<_> = (1..=5)
        .map(|i| stop(i, Stop::Failed))
        .chain((6..=20).map(|i| (i, Member, Status::Stop(Stop::Failed), None)))
        .collect();
    dashboard(&t, 20, &expected);
}

// Count each obligation independently, including several on the same row.
fn check_dashboard(t: &Team, now: Time) {
    let mut expected = BTreeMap::<String, Vec<Status>>::new();
    for (key, c) in t.inbox(None) {
        let who = match key {
            Cause::Message(_) => c.from,
            Cause::Delivery(n) => Some(t.attempts[&n].who),
            Cause::Result(i, _)
            | Cause::Reminder(i, _)
            | Cause::Wake(i, _)
            | Cause::GoalReview(i, _)
            | Cause::Deleted(i)
            | Cause::Lost(i) => Some(i),
        };
        let status = match c.content {
            Content::Note(_) | Content::Question(_) | Content::Answer { .. } => Status::Answer,
            Content::Stop(stop) => {
                if who.and_then(|i| {
                    t.chats
                        .get(&i)?
                        .see
                        .latest()
                        .turn
                        .map(|turn| Cause::Result(i, turn.id))
                }) == Some(key)
                {
                    Status::Stop(stop)
                } else {
                    Status::Earlier
                }
            }
            Content::GoalUnclear => Status::GoalReview,
            Content::LostTrack => Status::Lost,
            Content::Delivery(_) => Status::Delivery,
            _ => Status::Handoff,
        };
        expected
            .entry(who.map_or_else(|| "rig".into(), |i| i.to_string()))
            .or_default()
            .push(status);
    }
    for (&i, c) in &t.chats {
        let status = match c.see.latest().turn.map(|x| x.phase) {
            Some(Phase::Running(Some(Need::Permission))) => Status::Permission,
            Some(Phase::Running(Some(Need::Answer))) => Status::Answer,
            _ if c.see.done.is_some() && t.inbox(Some(i)).next().is_none() => continue,
            Some(Phase::Abandoned) => Status::Stop(Stop::CutOff),
            Some(Phase::Interrupted(_)) => Status::Stop(Stop::StoppedByYou),
            Some(Phase::UsageLimited) => Status::Stop(Stop::UsageLimited),
            _ => continue,
        };
        expected.entry(i.to_string()).or_default().push(status);
    }
    let mut seen = BTreeSet::new();
    for r in t.dashboard(now, |_| Details::default()) {
        assert!(seen.insert(r.id.clone()));
        if matches!(r.section, YourTurn | Interrupted) {
            let mut needs = expected.remove(&r.id).expect("unexpected attention");
            for status in std::iter::once(r.reason).chain(r.mail) {
                let Some(index) = needs.iter().position(|s| *s == status) else {
                    panic!("step {now} row {} unexpected {status:?} in {needs:?}", r.id)
                };
                needs.swap_remove(index);
            }
            assert!(
                needs.is_empty(),
                "step {now} row {} missing {needs:?}",
                r.id
            );
        } else {
            assert!(r.mail.is_empty());
        }
        if matches!(r.reason, Status::Stop(_)) && r.section == YourTurn {
            let i = r.id.parse().unwrap();
            let result = &t.cards[&Cause::Result(i, t.chats[&i].see.latest().turn.unwrap().id)];
            assert_eq!(result.holder, None);
            assert!(result.closed.is_none());
        }
        if r.action.is_some() {
            assert!(r.turn.is_some());
        }
    }
    assert!(expected.is_empty(), "step {now} missing {expected:?}");
}
fn check(t: &Team, now: Time) {
    check_dashboard(t, now);
    let mut replay = t.clone();
    let mut retired = Chat::default();
    retired.see.watch = Watch::Current;
    retired.see.latest.get_or_insert_default().turn = Some(Turn {
        id: id(1),
        phase: Phase::Completed(1),
    });
    retired.see.done = Some((id(1), 1));
    replay.chats.insert(99, retired);
    replay.settle(now);
    replay.chats.remove(&99);
    for (i, c) in &t.chats {
        assert_eq!(&replay.chats[i], c, "step {now} chat {i}");
    }
    for (k, c) in &replay.cards {
        assert_eq!(t.cards.get(k), Some(c), "step {now} card {k:?}");
    }
    assert_eq!(&replay, t);
    for c in t.cards.values().filter(|c| c.closed.is_none()) {
        if let Some(h) = c.holder {
            assert!(t.chats.contains_key(&h));
        }
    }
    assert!(
        !t.cards.keys().any(|k| matches!(k, Cause::Lost(_))),
        "step {now} {:?}",
        t.inbox(None)
            .filter(|(k, _)| matches!(k, Cause::Lost(_)))
            .collect::<Vec<_>>()
    );
}
#[test]
fn random_lives() {
    for seed in (0..80).chain([102385, 203957, 205342, 205701, 207315, 209537, 210050]) {
        assert!(
            std::panic::catch_unwind(|| life(seed)).is_ok(),
            "seed {seed}"
        );
    }
}
fn life(seed: u64) {
    run_life(seed, false);
    run_life(seed, true);
}
fn run_life(seed: u64, questions: bool) {
    let mut rng = fastrand::Rng::with_seed(seed);
    let mut t = setup(20);
    for n in 1..=400 {
        let i = *t.chats.keys().nth(rng.usize(..20)).unwrap();
        let j = *t.chats.keys().nth(rng.usize(..20)).unwrap();
        match rng.u8(0..if questions { 29 } else { 22 }) {
            22 | 23 => t.ask(i, n, day(), n).unwrap(),
            24 | 25 => {
                let question = t.inbox(None).find_map(|(k, c)| match k {
                    Cause::Message(q) if matches!(c.content, Content::Question(_)) => {
                        Some((c.from.unwrap(), q))
                    }
                    _ => None,
                });
                if let Some((who, q)) = question {
                    if rng.bool() {
                        t.take_back(who, q, n).unwrap();
                    } else if t.chats.contains_key(&who) {
                        t.answer(who, q, n, "Friday".into(), n).unwrap();
                        assert!(t.take_back(who, q, n).unwrap().is_some());
                    }
                }
            }
            26..=28 => {
                if matches!(
                    t.chats[&i].see.latest().turn,
                    Some(Turn {
                        phase: Phase::Running(_),
                        ..
                    })
                ) {
                    let mail = t.read_mail(n, i, n).unwrap();
                    for k in mail {
                        assert!(t.read(i, k));
                        if let Cause::Message(m) = k {
                            assert!(t.edit(i, m).is_err());
                        }
                        if t.cards[&k].closed.is_none() {
                            t.later(i, k, "next".into()).unwrap();
                        }
                    }
                }
            }
            17 => read(&mut t, i, n, Phase::Failed(n)),
            18 => {
                if let Some(turn) = t.chats[&i].see.latest().turn {
                    t.send(n, Some(i), Some(j), "request".into(), n).unwrap();
                    let _ = t.wait(
                        i,
                        turn.id,
                        Wait {
                            request: Some(Cause::Message(n)),
                            ..Wait::default()
                        },
                        n,
                    );
                }
            }
            19 => {
                if let Some((turn, _)) = t.done(i) {
                    let _ = t.decide(Event::Undo(i, turn), n);
                }
            }
            20 => {
                let k = t.inbox(None).next().map(|(k, _)| k);
                if let Some(key) = k {
                    t.decide(Event::Close(None, key, "settled".into()), n)
                        .unwrap();
                }
            }
            21 => {
                if let Some(turn) = t.chats[&i].see.latest().turn {
                    let _ = t.wait(i, turn.id, until(&[j], None), n);
                }
            }
            11 => t.paused = !t.paused,
            12..=14 => {
                if t.claim(n, i, n).is_some() {
                    match rng.u8(0..5) {
                        0 => {
                            t = t.clone();
                            t.outcome(n, Evidence::Unknown, n);
                        }
                        1 => t.outcome(n, Evidence::Refused, n),
                        2 => t.outcome(n, Evidence::Queued, n),
                        _ => {
                            t.outcome(n, Evidence::Read(id(n)), n);
                            read(&mut t, i, n, Phase::Running(None));
                        }
                    }
                }
            }
            15 => {
                if let Some((&key, _)) = t.attempts.iter().find(|(_, a)| {
                    a.who == i && matches!(a.evidence, Evidence::Unknown | Evidence::Queued)
                }) {
                    t.outcome(key, Evidence::Read(id(key)), n);
                    if t.chats[&i]
                        .see
                        .latest()
                        .turn
                        .is_none_or(|turn| turn.id < id(key))
                    {
                        read(&mut t, i, key, Phase::Completed(n));
                    }
                    t.outcome(key, Evidence::Unknown, n);
                }
            }
            7 => read(&mut t, i, n, Phase::Interrupted(n)),
            8 => read(&mut t, i, n, Phase::Abandoned),
            9 => {
                if let Some(turn) = t.chats[&i].see.latest().turn {
                    let _ = t.decide(Event::Observe(i, Input::Done(turn.id)), n);
                }
            }
            10 => {
                t.delete(i, n).unwrap();
                let rows = &mut t.chats.entry(1000 + n).or_default().see;
                rows.watch = Watch::Current;
                rows.decide(Input::Read(Snapshot::default()), n);
            }
            0 => {
                let _ = t.report_to(i, Some(j), true);
            }
            1 => read(
                &mut t,
                i,
                n,
                Phase::Running(match n % 3 {
                    0 => Some(Need::Permission),
                    1 => Some(Need::Answer),
                    _ => None,
                }),
            ),
            2 => read(&mut t, i, n, Phase::Completed(n)),
            4 => {
                if let Some(turn) = t.chats[&i].see.latest().turn {
                    let _ = t.wait(i, turn.id, until(&[j], Some(n + 10)), n);
                }
            }
            5 => {
                if let Some(turn) = t.chats[&i].see.latest().turn
                    && matches!(turn.phase, Phase::Running(_))
                {
                    read(
                        &mut t,
                        i,
                        (turn.id.as_u128() >> 80) as u64,
                        Phase::Completed(n),
                    );
                }
            }
            3 => t.send(n, Some(j), Some(i), "hi".into(), n).unwrap(),
            _ => {
                let key = t.inbox(Some(i)).next().map(|(k, _)| k);
                if let Some(k) = key {
                    t.close(Some(i), k, "handled".into(), n).unwrap();
                }
            }
        }
        t.settle(n);
        check(&t, n);
    }
}

fn until(ids: &[Id], until: Option<Time>) -> Wait {
    Wait {
        targets: ids.iter().map(|&i| (i, None)).collect(),
        request: None,
        until,
        paused: None,
    }
}
#[test]
fn s8_helpers_wake_without_taking_the_result() {
    let mut t = setup(4);
    for i in 1..=3 {
        read(&mut t, i, i, Phase::Running(None));
    }
    for i in 1..=2 {
        t.wait(i, id(i), until(&[3], None), 4).unwrap();
        read(&mut t, i, i, Phase::Completed(5));
        assert!(t.asleep(i));
    }
    dashboard(
        &t,
        5,
        &[
            (1, Asleep, Status::Asleep, None),
            (2, Asleep, Status::Asleep, None),
            (3, Working, Status::Working, None),
        ],
    );
    read(&mut t, 3, 3, Phase::Completed(6));
    for i in 1..=2 {
        assert_eq!(t.wake(i, 6), [Cause::Wake(i, id(i))]);
    }
    assert_eq!(t.inbox(None).count(), 1);
    dashboard(&t, 6, &[pending(1), pending(2), stop(3, Stop::Finished)]);
}
#[test]
fn s9_busy_at_deadline_keeps_the_wake() {
    let mut t = setup(4);
    for i in 1..=4 {
        read(&mut t, i, i, Phase::Running(None));
    }
    t.wait(1, id(1), until(&[2, 3, 4], Some(8)), 5).unwrap();
    t.settle(8);
    assert!(t.wake(1, 8).is_empty());
    for i in 2..=4 {
        read(&mut t, i, i, Phase::Completed(9));
    }
    read(&mut t, 1, 1, Phase::Completed(10));
    assert_eq!(t.wake(1, 10), [Cause::Wake(1, id(1))]);
    dashboard(
        &t,
        10,
        &[
            pending(1),
            stop(2, Stop::Finished),
            stop(3, Stop::Finished),
            stop(4, Stop::Finished),
        ],
    );
}
#[test]
fn a_clock_does_not_excuse_a_circle() {
    let mut t = setup(3);
    for i in 1..=2 {
        read(&mut t, i, i, Phase::Running(None));
    }
    t.wait(1, id(1), until(&[2], None), 2).unwrap();
    assert_eq!(
        t.wait(2, id(2), until(&[1], Some(9)), 2),
        Err(Refusal::Wait(Reason::Cycle(2)))
    );
    assert_eq!(
        t.wait(2, id(2), until(&[3], None), 2),
        Err(Refusal::Wait(Reason::DeadEnd(3)))
    );
}
#[test]
fn a_closed_request_wakes_its_author() {
    let mut t = setup(1);
    read(&mut t, 1, 1, Phase::Running(None));
    t.send(1, Some(1), None, "please".into(), 1).unwrap();
    let k = Cause::Message(1);
    t.wait(
        1,
        id(1),
        Wait {
            request: Some(k),
            ..Wait::default()
        },
        1,
    )
    .unwrap();
    read(&mut t, 1, 1, Phase::Completed(2));
    t.close(None, k, "no".into(), 3).unwrap();
    t.settle(3);
    assert_eq!(
        t.cards[&Cause::Wake(1, id(1))].content,
        Content::Woke(Reason::Closed(k))
    );
}

#[test]
fn s5_s6_resume_all_only_includes_cuts() {
    let mut t = setup(7);
    for i in 1..=4 {
        read(&mut t, i, i, Phase::Abandoned);
    }
    read(&mut t, 5, 5, Phase::Interrupted(5));
    read(&mut t, 6, 6, Phase::Running(None));
    assert!(t.inbox(None).next().is_none());
    read(&mut t, 7, 7, Phase::UsageLimited);
    assert_eq!(t.resume_all(8).collect::<Vec<_>>(), [1, 2, 3, 4, 7]);
    dashboard(
        &t,
        8,
        &[
            held(1, Stop::CutOff),
            held(2, Stop::CutOff),
            held(3, Stop::CutOff),
            held(4, Stop::CutOff),
            held(5, Stop::StoppedByYou),
            (6, Working, Status::Working, None),
            held(7, Stop::UsageLimited),
        ],
    );
    read(&mut t, 4, 4, Phase::Running(None));
    assert!(!t.chats[&4].held());
}
#[test]
fn done_ends_a_wait_and_closes_held_mail() {
    let mut t = setup(3);
    t.report_to(2, Some(1), false).unwrap();
    for i in 1..=3 {
        read(&mut t, i, i, Phase::Running(None));
    }
    t.wait(1, id(1), until(&[2], None), 3).unwrap();
    read(&mut t, 1, 1, Phase::Completed(4));
    read(&mut t, 2, 2, Phase::Interrupted(5));
    assert!(t.asleep(1));
    assert_eq!(
        t.wait(3, id(3), until(&[2], None), 6),
        Err(Refusal::Wait(Reason::Stopped(2)))
    );
    t.send(7, None, Some(2), "mail".into(), 7).unwrap();
    assert!(t.wake(2, 7).is_empty());
    t.decide(Event::Observe(2, Input::Done(id(2))), 8).unwrap();
    t.settle(8);
    assert!(!t.asleep(1));
    assert_eq!(t.wake(1, 8), [Cause::Wake(1, id(1))]);
    assert_eq!(t.inbox(Some(2)).count(), 0);
    t.send(9, None, Some(2), "new".into(), 9).unwrap();
    t.settle(9);
    assert!(t.wake(2, 9).is_empty());
    assert_eq!(t.done(2), Some((id(2), 8)));
    assert!(matches!(t.view(2, 9).state, State::CutOff(_)));
    read(&mut t, 2, 10, Phase::Running(None));
    assert!(!t.chats[&2].held());
}
#[test]
fn s10_deleting_a_stopped_pilot_moves_mail_and_workers() {
    let mut t = setup(3);
    t.report_to(3, Some(2), false).unwrap();
    t.report_to(2, Some(1), false).unwrap();
    read(&mut t, 2, 1, Phase::Interrupted(1));
    read(&mut t, 3, 2, Phase::Failed(2));
    assert!(t.wake(2, 2).is_empty());
    assert!(t.wake(1, 2).is_empty());
    t.delete(2, 3).unwrap();
    t.settle(3);
    assert_eq!(t.chats[&3].pilot, Some(1));
    assert_eq!(t.wake(1, 3), [Cause::Result(3, id(2))]);
    dashboard(
        &t,
        3,
        &[pending(1), (3, Member, Status::Stop(Stop::Failed), None)],
    );
}

#[test]
fn s3_a_stop_names_open_work_without_moving_it() {
    let mut t = setup(2);
    t.report_to(2, Some(1), false).unwrap();
    read(&mut t, 2, 1, Phase::Completed(1));
    t.claim(2, 1, 2).unwrap();
    t.outcome(2, Evidence::Read(id(3)), 3);
    read(&mut t, 1, 3, Phase::Completed(4));
    assert_eq!(t.claim(4, 1, 4).unwrap().mail, [Cause::Reminder(1, id(3))]);
    t.outcome(4, Evidence::Read(id(5)), 5);
    read(&mut t, 1, 5, Phase::Running(None));
    t.send(6, None, Some(1), "late".into(), 6).unwrap();
    read(&mut t, 1, 5, Phase::Completed(7));
    assert_eq!(t.cards[&Cause::Result(2, id(1))].holder, Some(1));
    assert!(t.leftovers(1).0.contains(&Cause::Result(2, id(1))));
    assert!(t.cards.contains_key(&Cause::Result(1, id(5))));
    assert_eq!(t.wake(1, 7), [Cause::Message(6)]);
    assert_eq!(t.claim(7, 1, 7).unwrap().mail, [Cause::Message(6)]);
    dashboard(
        &t,
        7,
        &[
            stop(1, Stop::Finished),
            (2, Member, Status::Stop(Stop::Finished), None),
        ],
    );
}
#[test]
fn pause_and_recovery_recompute_once() {
    let mut t = setup(2);
    t.paused = true;
    t.report_to(2, Some(1), false).unwrap();
    read(&mut t, 2, 1, Phase::Failed(1));
    assert!(t.claim(1, 1, 1).is_none());
    t.paused = false;
    t.chats.get_mut(&2).unwrap().see.watch = Watch::CatchingUp;
    assert!(t.claim(1, 1, 1).is_none());
    t.chats.get_mut(&2).unwrap().see.watch = Watch::Current;
    t.claim(1, 1, 1).unwrap();
    let mut restarted = t.clone();
    assert!(restarted.claim(2, 1, 2).is_none());
    restarted.outcome(1, Evidence::Unknown, 2);
    assert_eq!(restarted.inbox(None).count(), 1);
    assert!(restarted.claim(2, 1, 2).is_none());
    restarted.send(3, None, Some(1), "new".into(), 3).unwrap();
    assert_eq!(restarted.wake(1, 3), [Cause::Message(3)]);
    restarted.outcome(1, Evidence::Read(id(2)), 4);
    restarted.outcome(1, Evidence::Unknown, 5);
    assert!(restarted.read(1, Cause::Result(2, id(1))));
    assert_eq!(restarted.inbox(None).count(), 0);
}

#[test]
fn a_goal_only_restarts_on_its_own_wake_with_continuous_proof() {
    let mut t = setup(1);
    read(&mut t, 1, 1, Phase::Running(None));
    t.chats
        .get_mut(&1)
        .unwrap()
        .see
        .latest
        .get_or_insert_default()
        .goal = Some(GoalSnapshot {
        status: Goal::Active,
        updated: 1,
    });
    t.wait(1, id(1), until(&[], Some(5)), 1).unwrap();
    assert_eq!(t.goal_action(1), Some(GoalAction::Pause));
    let goal = GoalSnapshot {
        status: Goal::Paused,
        updated: 2,
    };
    t.chats.get_mut(&1).unwrap().wait.as_mut().unwrap().1.paused = Some(goal);
    let chat = t.chats.get_mut(&1).unwrap();
    chat.see.latest.get_or_insert_default().goal = Some(goal);
    chat.see
        .latest
        .get_or_insert_default()
        .turn
        .as_mut()
        .unwrap()
        .phase = Phase::Completed(3);
    t.settle(3);
    assert!(t.asleep(1));
    let mut gap = t.clone();
    gap.chats
        .get_mut(&1)
        .unwrap()
        .wait
        .as_mut()
        .unwrap()
        .1
        .paused = None;
    gap.settle(5);
    assert_eq!(gap.goal_action(1), None);
    assert!(gap.cards.contains_key(&Cause::GoalReview(1, id(1))));
    t.settle(5);
    assert_eq!(t.goal_action(1), Some(GoalAction::Start));
    assert!(t.claim(5, 1, 5).is_none());
    t.chats
        .get_mut(&1)
        .unwrap()
        .see
        .latest
        .get_or_insert_default()
        .turn = Some(Turn {
        id: id(6),
        phase: Phase::Running(None),
    });
    t.settle(6);
    assert_eq!(t.goal_action(1), None);
    assert!(t.cards.contains_key(&Cause::GoalReview(1, id(1))));
}
#[test]
fn a_read_card_can_stay_open_during_sleep() {
    let mut t = setup(1);
    t.send(1, None, Some(1), "review".into(), 1).unwrap();
    t.claim(2, 1, 2).unwrap();
    t.outcome(2, Evidence::Read(id(3)), 3);
    read(&mut t, 1, 3, Phase::Running(None));
    t.wait(1, id(3), until(&[], Some(10)), 3).unwrap();
    read(&mut t, 1, 3, Phase::Completed(4));
    assert!(t.asleep(1));
    assert!(t.due(1, 4).is_none());
}
#[test]
fn a_refusal_reaches_the_pilots_owner_immediately() {
    let mut t = setup(3);
    t.report_to(3, Some(2), false).unwrap();
    t.report_to(2, Some(1), false).unwrap();
    read(&mut t, 3, 1, Phase::Failed(1));
    t.claim(2, 2, 2).unwrap();
    t.outcome(2, Evidence::Refused, 2);
    assert_eq!(t.wake(1, 2), [Cause::Delivery(2)]);
    assert!(t.wake(2, 2).is_empty());
}

#[test]
fn a_refused_check_hands_the_list_to_the_owner() {
    let mut t = setup(2);
    t.report_to(2, Some(1), false).unwrap();
    t.send(1, None, Some(2), "mail".into(), 1).unwrap();
    read(&mut t, 2, 2, Phase::Completed(2));
    t.claim(3, 2, 3).unwrap();
    t.outcome(3, Evidence::Refused, 4);
    t.settle(4);
    assert_eq!(t.wake(1, 5), [Cause::Delivery(3)]);
    assert!(t.due(2, 5).is_none());
    assert!(t.attempts[&3].mail.contains(&Cause::Reminder(2, id(2))));
}

fn observe(i: Id, n: u64, phase: Phase) -> Event {
    Event::Observe(
        i,
        Input::Read(Snapshot {
            turn: Some(Turn { id: id(n), phase }),
            goal: None,
        }),
    )
}
#[test]
fn undo_restores_only_the_interruption_and_never_retracts_the_news() {
    let mut t = setup(2);
    t.decide(observe(2, 2, Phase::Running(None)), 2).unwrap();
    t.decide(observe(1, 1, Phase::Running(None)), 2).unwrap();
    t.wait(1, id(1), until(&[2], None), 2).unwrap();
    t.decide(observe(1, 1, Phase::Completed(3)), 3).unwrap();
    let cut = observe(2, 2, Phase::Abandoned);
    assert_eq!(
        t.decide(cut.clone(), 4).unwrap(),
        [Change::Cut(
            2,
            Attention {
                reason: Stop::CutOff,
                turn_id: id(2)
            }
        )]
    );
    assert!(t.decide(cut, 4).unwrap().is_empty());
    assert_eq!(
        t.decide(Event::Observe(2, Input::Done(id(2))), 5).unwrap(),
        [Change::Done {
            who: 2,
            turn: id(2),
            by: None
        }]
    );
    let mail = t.claim(6, 1, 6).unwrap().mail.clone();
    assert_eq!(t.cards[&mail[0]].content, Content::Woke(Reason::Over(2)));
    assert_eq!(
        t.decide(Event::Undo(2, id(2)), 6).unwrap(),
        [Change::Undone(2, id(2))]
    );
    assert!(t.chats[&2].see.view(6).resume_all());
    assert!(t.due(1, 6).is_none());
    assert_eq!(
        t.decide(observe(2, 7, Phase::Running(None)), 7).unwrap(),
        [Change::Resumed {
            who: 2,
            previous: id(2),
            turn: id(7)
        }]
    );
    assert_eq!(
        t.decide(observe(2, 7, Phase::Interrupted(8)), 8).unwrap(),
        [Change::Interrupted(2, id(7))]
    );
}
#[test]
fn undo_expires_at_twenty_four_hours() {
    let mut t = setup(1);
    t.decide(observe(1, 1, Phase::Completed(1)), 1).unwrap();
    t.decide(Event::Observe(1, Input::Done(id(1))), 2).unwrap();
    let mut expired = t.clone();
    assert_eq!(
        expired.decide(Event::Undo(1, id(1)), 2 + RECENT),
        Err(Refusal::Stale)
    );
    t.decide(Event::Undo(1, id(1)), 1 + RECENT).unwrap();
    assert_eq!(t.inbox(None).count(), 1);
    assert!(t.wake(1, RECENT + 1).is_empty());
}

#[test]
fn mail_read_with_a_reminder_is_not_stranded() {
    let mut t = setup(1);
    t.send(1, None, Some(1), "first".into(), 1).unwrap();
    read(&mut t, 1, 2, Phase::Completed(2));
    t.send(3, None, Some(1), "before dispatch".into(), 3)
        .unwrap();
    t.claim(4, 1, 4).unwrap();
    t.outcome(4, Evidence::Read(id(5)), 5);
    read(&mut t, 1, 5, Phase::Completed(6));
    assert!(t.leftovers(1).0.contains(&Cause::Message(3)));
    assert!(t.due(1, 6).is_none());
}

#[test]
fn closing_a_failed_wake_does_not_leave_a_silent_waiter() {
    let mut t = setup(2);
    read(&mut t, 1, 1, Phase::Running(None));
    read(&mut t, 2, 2, Phase::Running(None));
    t.wait(1, id(1), until(&[], Some(3)), 1).unwrap();
    t.wait(2, id(2), until(&[1], None), 2).unwrap();
    read(&mut t, 1, 1, Phase::Completed(2));
    read(&mut t, 2, 2, Phase::Completed(2));
    t.settle(3);
    t.claim(4, 1, 4).unwrap();
    t.outcome(4, Evidence::Refused, 5);
    t.decide(
        Event::Close(None, Cause::Delivery(4), "cannot deliver".into()),
        6,
    )
    .unwrap();
    assert_eq!(t.wake(2, 6), [Cause::Wake(2, id(2))]);
    check(&t, 6);
}

#[test]
fn a_late_read_prevents_a_second_check() {
    let mut t = setup(1);
    t.send(1, None, Some(1), "first".into(), 1).unwrap();
    read(&mut t, 1, 2, Phase::Completed(2));
    t.claim(3, 1, 3).unwrap();
    t.outcome(3, Evidence::Unknown, 3);
    read(&mut t, 1, 4, Phase::Completed(4));
    assert!(t.due(1, 4).is_none());
    t.outcome(3, Evidence::Read(id(4)), 5);
    t.settle(5);
    assert!(t.due(1, 5).is_none());
    assert!(t.cards.contains_key(&Cause::Result(1, id(4))));
}

#[test]
fn failed_reader_wakes_the_author_of_an_unanswered_request() {
    let mut t = setup(2);
    read(&mut t, 1, 1, Phase::Running(None));
    t.send(2, Some(1), Some(2), "please".into(), 2).unwrap();
    t.wait(
        1,
        id(1),
        Wait {
            request: Some(Cause::Message(2)),
            ..Wait::default()
        },
        2,
    )
    .unwrap();
    read(&mut t, 1, 1, Phase::Completed(3));
    t.claim(4, 2, 4).unwrap();
    t.outcome(4, Evidence::Read(id(5)), 5);
    read(&mut t, 2, 5, Phase::Failed(6));
    t.decide(Event::Observe(2, Input::Done(id(5))), 7).unwrap();
    assert_eq!(t.cards[&Cause::Message(2)].holder, Some(2));
    assert_eq!(
        t.cards[&Cause::Wake(1, id(1))].content,
        Content::Woke(Reason::Result(2, id(5)))
    );
}
#[test]
fn a_revert_to_a_closed_result_stays_accounted_for() {
    let mut t = setup(1);
    let stop = observe(1, 1, Phase::Completed(1));
    t.decide(stop.clone(), 1).unwrap();
    t.decide(Event::Observe(1, Input::Done(id(1))), 2).unwrap();
    t.decide(observe(1, 3, Phase::Running(None)), 3).unwrap();
    t.decide(stop, 4).unwrap();
    assert_eq!(t.done(1), Some((id(1), 2)));
    assert!(t.chats[&1].see.done.is_none());
}

#[test]
fn the_safety_net_shows_one_user_card_when_dispatch_loses_the_only_exit() {
    let mut t = setup(1);
    t.send(1, None, Some(1), "mail".into(), 1).unwrap();
    t.claim(2, 1, 2).unwrap();
    t.outcome(2, Evidence::Unknown, 3);
    // Inject a rule bug by dropping the only actionable outcome.
    t.cards.remove(&Cause::Delivery(2));
    t.settle(4);
    t.settle(5);
    assert_eq!(
        t.inbox(None).map(|(k, _)| k).collect::<Vec<_>>(),
        [Cause::Lost(1)]
    );
    assert_eq!(t.cards[&Cause::Lost(1)].at, 4);
}

#[test]
fn closing_a_pilots_stop_accepts_its_open_work_until_new_mail() {
    let mut t = setup(2);
    t.report_to(2, Some(1), false).unwrap();
    read(&mut t, 2, 1, Phase::Completed(1));
    t.claim(2, 1, 2).unwrap();
    t.outcome(2, Evidence::Read(id(3)), 3);
    read(&mut t, 1, 3, Phase::Completed(3));
    t.claim(4, 1, 4).unwrap();
    t.outcome(4, Evidence::Read(id(5)), 5);
    read(&mut t, 1, 5, Phase::Completed(5));
    assert_eq!(t.inbox(None).count(), 1);
    t.decide(Event::Observe(1, Input::Done(id(5))), 6).unwrap();
    assert_eq!(t.inbox(None).count(), 0);
    assert_eq!(t.leftovers(1).0, [Cause::Result(2, id(1))]);
    assert_eq!(
        t.dashboard(6, |_| Details::default())[0].action,
        Some(Action::Undo)
    );
    t.send(7, None, Some(1), "continue".into(), 7).unwrap();
    assert_eq!(t.wake(1, 7), [Cause::Message(7)]);
}

#[test]
fn late_proof_after_resolution_retires_only_the_redundant_reminder() {
    let mut t = setup(1);
    t.send(1, None, Some(1), "first".into(), 1).unwrap();
    read(&mut t, 1, 2, Phase::Completed(2));
    t.claim(3, 1, 3).unwrap();
    t.outcome(3, Evidence::Unknown, 3);
    t.decide(Event::Close(None, Cause::Delivery(3), "resolved".into()), 4)
        .unwrap();
    t.send(5, None, Some(1), "second".into(), 5).unwrap();
    read(&mut t, 1, 6, Phase::Completed(6));
    t.outcome(3, Evidence::Read(id(6)), 7);
    t.settle(7);
    assert_eq!(t.wake(1, 7), [Cause::Message(5)]);
    assert!(t.cards.contains_key(&Cause::Result(1, id(6))));
    check(&t, 7);
}

#[test]
fn revert_to_a_turn_with_a_spent_wake_keeps_the_exit() {
    let mut t = setup(1);
    read(&mut t, 1, 1, Phase::Running(None));
    t.wait(1, id(1), until(&[], Some(3)), 1).unwrap();
    read(&mut t, 1, 1, Phase::Completed(2));
    t.settle(3);
    t.claim(4, 1, 4).unwrap();
    t.outcome(4, Evidence::Read(id(5)), 5);
    read(&mut t, 1, 5, Phase::Running(None));
    t.decide(observe(1, 1, Phase::Completed(2)), 6).unwrap();
    check(&t, 6);
    assert_eq!(t.wake(1, 6), [Cause::Reminder(1, id(1))]);
}

#[test]
fn reassignment_does_not_readdress_a_result_or_grant_undo() {
    let mut t = setup(2);
    read(&mut t, 1, 1, Phase::Running(None));
    t.report_to(2, Some(1), false).unwrap();
    read(&mut t, 2, 2, Phase::Failed(2));
    t.report_to(2, None, true).unwrap();
    dashboard(&t, 2, &[(1, Working, Status::Working, None)]);
    t.close(Some(1), Cause::Result(2, id(2)), "handled".into(), 3)
        .unwrap();
    dashboard(&t, 3, &[(1, Working, Status::Working, None)]);
    read(&mut t, 2, 4, Phase::Completed(4));
    t.report_to(2, Some(1), true).unwrap();
    dashboard(
        &t,
        4,
        &[(1, Working, Status::Working, None), stop(2, Stop::Finished)],
    );
    t.decide(Event::Observe(2, Input::Done(id(4))), 5).unwrap();
    dashboard(
        &t,
        5,
        &[
            (1, Working, Status::Working, None),
            (2, Done, Status::Done, Some(Action::Undo)),
        ],
    );
    dashboard(&t, 5 + RECENT, &[(1, Working, Status::Working, None)]);
}

#[test]
fn loss_of_watch_keeps_the_reason_but_disables_actions() {
    let mut t = setup(1);
    read(&mut t, 1, 1, Phase::Completed(1));
    for watch in [Watch::NotWatching { since: 2 }, Watch::CatchingUp] {
        t.decide(Event::Observe(1, Input::Observe(watch)), 3)
            .unwrap();
        dashboard(&t, 3, &[(1, YourTurn, Status::Stop(Stop::Finished), None)]);
    }
    t.decide(Event::Observe(1, Input::Observe(Watch::Current)), 4)
        .unwrap();
    dashboard(&t, 4, &[stop(1, Stop::Finished)]);
}

#[test]
fn a_question_stays_visible_after_done_and_deletion() {
    let mut t = setup(1);
    t.send(1, Some(1), None, "Which route?".into(), 1).unwrap();
    read(&mut t, 1, 2, Phase::Completed(2));
    dashboard(&t, 2, &[stop(1, Stop::Finished)]);
    assert_eq!(
        t.dashboard(2, |_| Details::default())[0].mail,
        [Status::Answer]
    );
    t.decide(Event::Observe(1, Input::Done(id(2))), 3).unwrap();
    dashboard(&t, 3, &[(1, YourTurn, Status::Answer, Some(Action::Undo))]);
    t.decide(Event::Undo(1, id(2)), 3).unwrap();
    dashboard(&t, 3, &[stop(1, Stop::Finished)]);
    assert_eq!(
        t.dashboard(3, |_| Details::default())[0].mail,
        [Status::Answer]
    );
    t.decide(Event::Observe(1, Input::Done(id(2))), 3).unwrap();
    t.delete(1, 4).unwrap();
    dashboard(&t, 4, &[(1, YourTurn, Status::Answer, None)]);
}

#[test]
fn core_order_names_and_latest_text_survive_projection() {
    let mut t = setup(1);
    t.chats.insert(u64::MAX, t.chats[&1].clone());
    read(&mut t, 1, 1, Phase::Running(None));
    read(&mut t, u64::MAX, 2, Phase::Running(None));
    let rows = t.dashboard(3, |i| Details {
        order: usize::from(i == 1),
        name: format!("Conversation {i}"),
        started: Some(2),
        ..Details::default()
    });
    assert_eq!(rows[0].id, u64::MAX.to_string());
    assert_eq!(rows[0].since, Some(2));
    assert_eq!(rows[1].name, "Conversation 1");
    assert!(rows[1].line.is_none());
}

#[test]
fn ninety_old_chats_are_settled_even_after_restart() {
    let mut t = Team::default();
    for i in 1..=90 {
        t.chats.entry(i).or_default();
        let phase = match i % 5 {
            0 => Phase::Interrupted(i),
            1 => Phase::Completed(i),
            2 => Phase::Failed(i),
            3 => Phase::Abandoned,
            _ => Phase::UsageLimited,
        };
        for input in [
            observe(i, i, phase),
            Event::Observe(i, Input::Observe(Watch::Current)),
        ] {
            assert!(t.decide(input, 100).unwrap().is_empty());
        }
        assert_eq!(t.view(i, 100).section, None);
        assert_eq!(t.done(i), None);
    }
    let mut restarted = t.clone();
    restarted.settle(101);
    assert_eq!(t, restarted);
    assert!(t.cards.is_empty());
    dashboard(&t, 101, &[]);
    assert_eq!(t.resume_all(101).count(), 0);
    t.decide(observe(1, 100, Phase::Completed(102)), 102)
        .unwrap();
    dashboard(&t, 102, &[stop(1, Stop::Finished)]);
    t.decide(Event::Observe(1, Input::Done(id(100))), 103)
        .unwrap();
    t.decide(observe(1, 1, Phase::Completed(1)), 104).unwrap();
    dashboard(&t, 104, &[]);
    assert_eq!(t.cards.len(), 1);
}

#[test]
fn put_away_hides_only_quiet_rows() {
    let mut t = setup(5);
    t.report_to(2, Some(1), false).unwrap();
    read(&mut t, 1, 1, Phase::Running(None));
    read(&mut t, 2, 2, Phase::Completed(2));
    read(&mut t, 3, 3, Phase::Completed(3));
    t.decide(Event::Observe(3, Input::Done(id(3))), 4).unwrap();
    read(&mut t, 4, 4, Phase::Running(Some(Need::Permission)));
    read(&mut t, 5, 5, Phase::Running(None));
    t.wait(5, id(5), until(&[1], None), 5).unwrap();
    read(&mut t, 5, 5, Phase::Completed(6));
    let away = |t: &Team| {
        t.dashboard(7, |_| Details {
            put_away: true,
            ..Details::default()
        })
        .into_iter()
        .map(|r| (r.id, r.reason))
        .collect::<Vec<_>>()
    };
    assert_eq!(
        away(&t),
        [
            ("1".into(), Status::Working),
            ("4".into(), Status::Permission),
            ("5".into(), Status::Asleep)
        ]
    );
    let restored = t.dashboard(7, |_| Details::default());
    assert_eq!(restored[1].section, Member);
    assert_eq!(restored[2].action, Some(Action::Undo));
    t.send(7, None, Some(2), "continue".into(), 7).unwrap();
    assert_eq!(away(&t)[1], ("2".into(), Status::Pending));
    t.send(8, Some(3), None, "question".into(), 7).unwrap();
    assert_eq!(away(&t)[2], ("3".into(), Status::Answer));
}

#[test]
fn mail_to_a_previously_stopped_import_needs_a_human() {
    let mut t = Team::default();
    t.chats.entry(1).or_default().see.watch = Watch::Current;
    t.decide(observe(1, 1, Phase::Interrupted(1)), 2).unwrap();
    dashboard(&t, 2, &[]);
    t.send(1, None, Some(1), "new".into(), 3).unwrap();
    t.settle(3);
    dashboard(&t, 3, &[held(1, Stop::StoppedByYou)]);
    assert!(t.due(1, 3).is_none());
    t.decide(Event::Observe(1, Input::Done(id(1))), 4).unwrap();
    dashboard(&t, 4, &[(1, Done, Status::Done, Some(Action::Undo))]);
    t.decide(Event::Undo(1, id(1)), 5).unwrap();
    dashboard(&t, 5, &[held(1, Stop::StoppedByYou)]);
}

#[test]
fn a_new_goal_after_import_holds_mail_until_the_gap_ends() {
    let mut t = Team::default();
    t.chats.entry(1).or_default().see.watch = Watch::Current;
    t.decide(observe(1, 1, Phase::Completed(100)), 100).unwrap();
    let mut next = t.chats[&1].see.latest();
    next.goal = Some(GoalSnapshot {
        status: Goal::Active,
        updated: 101,
    });
    t.decide(Event::Observe(1, Input::Read(next)), 101).unwrap();
    let rows = t.dashboard(101, |_| Details {
        put_away: true,
        ..Details::default()
    });
    assert_eq!(rows.first().map(|r| r.reason), Some(Status::GoalGap));
    let mut with_mail = t.clone();
    with_mail.send(1, None, Some(1), "new".into(), 102).unwrap();
    assert!(with_mail.due(1, 100 + GOAL_GAP).is_none());
    assert!(with_mail.due(1, 101 + GOAL_GAP).is_some());
    t.settle(101 + GOAL_GAP);
    dashboard(&t, 101 + GOAL_GAP, &[stop(1, Stop::GoalStalled)]);
}
fn day() -> Question {
    Question {
        text: "Which day?".into(),
        why: Some("Book the van".into()),
        choices: vec!["Friday".into(), "Saturday".into()],
    }
}
#[test]
fn s4_ten_questions_with_withdrawal_in_both_orders() {
    let mut t = setup(2);
    read(&mut t, 2, 1, Phase::Running(None));
    for n in 1..=10 {
        t.ask(2, n, day(), n).unwrap();
    }
    let mut t = t.clone();
    assert_eq!(t.take_back(1, 1, 11), Err(Refusal::NotHolder));
    assert_eq!(t.take_back(2, 1, 11), Ok(None));
    assert_eq!(t.answer(2, 1, 11, "Friday".into(), 12), Err(Refusal::Stale));
    t.answer(2, 2, 12, "Friday".into(), 12).unwrap();
    assert_eq!(
        t.answer(2, 2, 13, "Saturday".into(), 12),
        Err(Refusal::Stale)
    );
    assert_eq!(t.take_back(2, 2, 13), Ok(Some(12)));
    assert_eq!(t.inbox(None).count(), 8);
    assert_eq!(t.inbox(Some(2)).count(), 1);
    assert_eq!(t.chats[&2].see.latest().turn.unwrap().id, id(1));
    t.delete(2, 14).unwrap();
    assert_eq!(
        t.answer(2, 3, 14, "Friday".into(), 14),
        Err(Refusal::Missing)
    );
    assert!(t.cards[&Cause::Message(3)].closed.is_none());
}

#[test]
fn s2_s12_answers_join_work_as_one_batch_and_notes_wait() {
    let mut t = setup(1);
    read(&mut t, 1, 1, Phase::Running(None));
    t.send(1, None, Some(1), "note".into(), 1).unwrap();
    for n in 2..=3 {
        t.ask(1, n, day(), n).unwrap();
        t.answer(1, n, n + 2, "Saturday".into(), 4).unwrap();
    }
    let [a, b] = [Cause::Message(4), Cause::Message(5)];
    assert_eq!(t.claim(1, 1, 4).unwrap().mail, [a, b]);
    assert!(t.edit(1, 4).is_err());
    t.outcome(1, Evidence::Read(id(1)), 5);
    t.later(1, a, "after the quote".into()).unwrap();
    t.close(Some(1), b, "booked".into(), 6).unwrap();
    assert!(t.wake(1, 6).is_empty());
    read(&mut t, 1, 1, Phase::Completed(7));
    assert_eq!(
        t.claim(2, 1, 7).unwrap().mail,
        [Cause::Message(1), Cause::Reminder(1, id(1))]
    );
    t.outcome(2, Evidence::Read(id(8)), 8);
    read(&mut t, 1, 8, Phase::Completed(9));
    assert_eq!(t.cards[&a].later.as_deref(), Some("after the quote"));
    assert_eq!(t.leftovers(1).0, [Cause::Message(1), a]);
    assert!(t.wake(1, 9).is_empty());
}
#[test]
fn s4_answer_wakes_a_waiter_but_respects_a_stop() {
    let mut t = setup(1);
    read(&mut t, 1, 1, Phase::Running(None));
    t.ask(1, 1, day(), 1).unwrap();
    t.wait(
        1,
        id(1),
        Wait {
            request: Some(Cause::Message(1)),
            ..Wait::default()
        },
        1,
    )
    .unwrap();
    read(&mut t, 1, 1, Phase::Completed(2));
    assert!(t.asleep(1));
    t.answer(1, 1, 2, "Saturday".into(), 3).unwrap();
    t.settle(3);
    assert!(!t.asleep(1));
    assert!(t.wake(1, 3).contains(&Cause::Message(2)));
    read(&mut t, 1, 4, Phase::Interrupted(4));
    assert!(t.wake(1, 4).is_empty());
}
#[test]
fn command_hands_over_the_edited_answer_before_any_turn_receipt() {
    let mut t = setup(1);
    t.ask(1, 1, day(), 1).unwrap();
    t.answer(1, 1, 2, "Friday".into(), 2).unwrap();
    let k = Cause::Message(2);
    t.edit(1, 2).unwrap();
    assert!(t.read_mail(1, 1, 3).unwrap().is_empty());
    assert!(t.claim(2, 1, 3).is_none());
    assert!(!t.read(1, k));
    t.put_back(1, 2, Some("Saturday".into())).unwrap();
    assert_eq!(t.read_mail(3, 1, 4).unwrap(), [k]);
    assert!(t.read(1, k));
    assert_eq!(
        t.cards[&k].content,
        Content::Answer {
            question: 1,
            text: "Saturday".into()
        }
    );
    assert!(t.edit(1, 2).is_err());
    assert!(t.claim(4, 1, 4).is_none());
    t.later(1, k, "after quote".into()).unwrap();
    t.close(Some(1), k, "booked".into(), 5).unwrap();
    check(&t, 5);
}
#[test]
fn a_command_receipt_survives_an_earlier_failed_send() {
    for late in [false, true] {
        let mut t = setup(1);
        read(&mut t, 1, 1, Phase::Running(None));
        t.ask(1, 1, day(), 1).unwrap();
        t.answer(1, 1, 2, "Friday".into(), 2).unwrap();
        let k = Cause::Message(2);
        t.claim(1, 1, 2).unwrap();
        if !late {
            t.outcome(1, Evidence::Unknown, 3);
        }
        assert_eq!(t.read_mail(2, 1, 4).unwrap(), [k]);
        t.outcome(1, Evidence::Refused, 5);
        assert!(t.read(1, k));
        assert_eq!(t.inbox(None).count(), 0);
        assert_eq!(t.inbox(Some(1)).count(), 1);
        assert!(t.wake(1, 6).is_empty());
        check(&t, 6);
    }
}

#[test]
fn edited_answer_survives_agent_done_but_not_user_done_on_an_interruption() {
    let mut t = setup(1);
    read(&mut t, 1, 1, Phase::Running(None));
    t.ask(1, 1, day(), 1).unwrap();
    t.answer(1, 1, 2, "Friday".into(), 2).unwrap();
    t.edit(1, 2).unwrap();
    let k = Cause::Message(t.take_back(1, 1, 3).unwrap().unwrap());
    assert_eq!(t.close(Some(1), k, "ok".into(), 3), Err(Refusal::Stale));
    assert_eq!(t.later(1, k, "later".into()), Err(Refusal::Stale));
    t.put_back(1, 2, Some("Saturday".into())).unwrap();
    t.edit(1, 2).unwrap();
    read(&mut t, 1, 2, Phase::Interrupted(4));
    t.decide(Event::Observe(1, Input::Done(id(2))), 5).unwrap();
    assert!(t.cards[&k].closed.is_some());
    assert!(!t.cards[&k].editing);
}
#[test]
fn handoff_does_not_make_claimed_words_editable() {
    for how in 0..3 {
        let mut t = setup(2);
        t.report_to(2, Some(1), false).unwrap();
        t.ask(2, 1, day(), 1).unwrap();
        t.answer(2, 1, 2, "Friday".into(), 2).unwrap();
        match how {
            0 => {
                t.read_mail(1, 2, 3).unwrap();
            }
            1 => {
                t.claim(1, 2, 3).unwrap();
            }
            _ => {}
        }
        t.delete(2, 4).unwrap();
        assert_eq!(t.edit(1, 2).is_ok(), how == 2);
        assert_eq!(t.wake(1, 4).contains(&Cause::Message(2)), how != 2);
    }
}
#[test]
fn reading_mail_during_a_reminder_does_not_start_another_turn() {
    for early in [false, true] {
        let mut t = setup(1);
        read(&mut t, 1, 1, Phase::Running(None));
        t.send(1, None, Some(1), "later".into(), 1).unwrap();
        t.read_mail(1, 1, 1).unwrap();
        read(&mut t, 1, 1, Phase::Completed(2));
        assert_eq!(t.claim(2, 1, 2).unwrap().mail, [Cause::Reminder(1, id(1))]);
        t.outcome(2, Evidence::Unknown, 2);
        read(&mut t, 1, 3, Phase::Running(None));
        if early {
            t.outcome(2, Evidence::Read(id(3)), 3);
        }
        t.read_mail(3, 1, 3).unwrap();
        read(&mut t, 1, 3, Phase::Completed(4));
        assert!(t.wake(1, 4).is_empty());
        t.outcome(2, Evidence::Read(id(3)), 5);
        t.settle(5);
        assert!(t.cards.contains_key(&Cause::Result(1, id(3))));
        assert!(t.wake(1, 5).is_empty());
    }
}
