use rig_rules::{team::*, *};

fn id(n: u64) -> TurnId {
    TurnId::from_u128((u128::from(n) << 80) | (7 << 76) | (2 << 62))
}
fn setup(n: Id) -> Team {
    let mut t = Team::default();
    for i in 1..=n {
        t.chats.entry(i).or_default().see.watch = Watch::Current;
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
}
#[test]
fn s2_s12_busy_worker_gets_one_batch_user_first() {
    let mut t = setup(2);
    read(&mut t, 2, 1, Phase::Running(None));
    t.send(1, Some(1), Some(2), "pilot".into(), 1).unwrap();
    t.send(2, None, Some(2), "user".into(), 2).unwrap();
    assert!(t.wake(2, 2).is_empty());
    read(&mut t, 2, 3, Phase::Completed(3));
    assert_eq!(t.wake(2, 3), [Cause::Message(2), Cause::Message(1)]);
    assert_eq!(t.cards[&Cause::Message(1)].at, 1);
}
#[test]
fn s4_question_goes_straight_to_the_user() {
    let mut t = setup(2);
    t.report_to(2, Some(1), false).unwrap();
    read(&mut t, 2, 1, Phase::Running(None));
    t.send(1, Some(2), None, "why?".into(), 1).unwrap();
    assert_eq!(t.inbox(None).count(), 1);
    assert_eq!(
        t.close(Some(1), Cause::Message(1), "ok".into(), 2),
        Err(Refusal::NotHolder)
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
}

fn check(t: &Team, now: Time) {
    let mut replay = t.clone();
    replay.settle(now);
    assert_eq!(&replay, t);
    for (&i, c) in &t.chats {
        if let State::Finished(a) = c.see.view(now).state {
            assert!(
                t.asleep(i)
                    || t.cards.contains_key(&Cause::Wake(i, a.turn_id))
                    || t.cards[&Cause::Result(i, a.turn_id)].closed.is_none()
            );
        }
    }
}
#[test]
fn random_lives() {
    for seed in 0..10 {
        assert!(
            std::panic::catch_unwind(|| life(seed)).is_ok(),
            "seed {seed}"
        );
    }
}
fn life(seed: u64) {
    let mut rng = fastrand::Rng::with_seed(seed);
    let mut t = setup(20);
    for n in 1..=250 {
        let i = rng.u64(1..=20);
        let j = rng.u64(1..=20);
        match rng.u8(0..11) {
            7 => read(&mut t, i, n, Phase::Interrupted(n)),
            8 => read(&mut t, i, n, Phase::Abandoned),
            9 => {
                if let Some(turn) = t.chats[&i].see.latest.turn {
                    let _ = t.done_interruption(i, turn.id, n);
                }
            }
            10 => {
                t.delete(i, n).unwrap();
                t.chats.entry(i).or_default().see.watch = Watch::Current;
            }
            0 => {
                let _ = t.report_to(i, Some(j), true);
            }
            1 => read(&mut t, i, n, Phase::Running(None)),
            2 => read(&mut t, i, n, Phase::Completed(n)),
            4 => {
                if let Some(turn) = t.chats[&i].see.latest.turn {
                    let _ = t.wait(i, turn.id, until(&[j], Some(n + 10)), n);
                }
            }
            5 => {
                if let Some(turn) = t.chats[&i].see.latest.turn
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
    read(&mut t, 3, 3, Phase::Completed(6));
    for i in 1..=2 {
        assert_eq!(t.wake(i, 6), [Cause::Wake(i, id(i))]);
    }
    assert_eq!(t.inbox(None).count(), 1);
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
    t.done_interruption(2, id(2), 8).unwrap();
    t.settle(8);
    assert!(!t.asleep(1));
    assert!(t.wake(1, 8).contains(&Cause::Result(2, id(2))));
    assert_eq!(t.inbox(Some(2)).count(), 0);
    t.send(9, None, Some(2), "new".into(), 9).unwrap();
    t.settle(9);
    assert!(t.wake(2, 9).is_empty());
    assert!(t.chats[&2].see.done.is_none());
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
}
