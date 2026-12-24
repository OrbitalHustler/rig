use rig_pages::{PageCommand::*, page_command, transport::Failure};

#[test]
fn no_core_no_write_or_initialization() {
    let profile = tempfile::tempdir().unwrap();
    let db = profile.path().join("pages.sqlite");
    std::fs::File::create(&db).unwrap();
    let Err((Failure::NotDispatched, error)) = page_command(
        profile.path(),
        Create {
            parent: None,
            title: None,
            body: "pending".into(),
        },
    ) else {
        panic!("Must require Core")
    };
    assert!(error.to_string().contains("open Rig"), "{error}");
    assert_eq!(db.metadata().unwrap().len(), 0);
}
