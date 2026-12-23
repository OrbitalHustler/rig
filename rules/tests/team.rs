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
            assert!(t.cards[&Cause::Result(i, a.turn_id)].closed.is_none());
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
        match rng.u8(0..5) {
            0 => {
                let _ = t.report_to(i, Some(j), true);
            }
            1 => read(&mut t, i, n, Phase::Running(None)),
            2 => read(&mut t, i, n, Phase::Completed(n)),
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
