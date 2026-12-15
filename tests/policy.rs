use async_compact::machine::*;

const ID: Option<&str> = Some("@deepseek-ai/dsh-command-compact");

fn start(job: &mut Job) {
    let submitted = job.start(false, false, ID, 5.0);
    assert_eq!(submitted.reply.kind, Kind::Success);
    assert_eq!(
        submitted.launch,
        Some(Launch {
            line: "/compact".into(),
            timeout: 300_000
        })
    );
}

#[test]
fn first_stop_wins_until_settled() {
    let mut job = Job::default();
    start(&mut job);
    assert!(job.stop(Reason::Unload));
    assert!(!job.stop(Reason::Timeout));
    assert!(job.start(false, false, ID, 20.0).launch.is_none());
    assert!(
        job.finish(None, 300_006.0)
            .into_warning()
            .unwrap()
            .contains("插件停用")
    );
    start(&mut job);
}

#[test]
fn confirmed_success_wins_cancel_race() {
    let mut job = Job::default();
    start(&mut job);
    assert!(job.stop(Reason::Unload));
    let result = Reply {
        kind: Kind::Success,
        text: "摘要已写入".into(),
    };
    let done = job.finish(Some(result), 54_060.0);
    assert_eq!(done.text, "摘要已写入（54.1 秒）");
    assert_eq!(done.into_warning(), None);
}

#[test]
fn rejected_request_stays_idle() {
    let mut job = Job::default();
    for (closing, aborted, id) in [
        (true, false, ID),
        (false, true, ID),
        (false, false, None),
        (false, false, Some("third-party")),
    ] {
        let denied = job.start(closing, aborted, id, 1.0);
        assert!(denied.launch.is_none());
        assert_eq!(denied.reply.kind, Kind::Error);
        assert!(!job.stop(Reason::Timeout));
    }
    start(&mut job);
}

#[test]
fn native_error_takes_precedence_over_fallback() {
    let mut job = Job::default();
    start(&mut job);
    assert!(job.stop(Reason::Timeout));
    let error = Reply {
        kind: Kind::Error,
        text: "引擎忙".into(),
    };
    assert_eq!(
        job.finish(Some(error), 60.0).into_warning().as_deref(),
        Some("引擎忙")
    );
}
