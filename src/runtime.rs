use tokio::time::{Duration, Instant, sleep_until};
use tokio_util::sync::CancellationToken;

pub const TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug)]
pub enum CompactError {
    /// 原生命令明确返回的错误信息。
    Native(String),
    /// 未取得有效结果，不能据此断定压缩是否已完成。
    Interrupted,
}

pub async fn wait(
    command: impl Future<Output = Result<(), CompactError>>,
    unload: &CancellationToken,
    deadline: Instant,
    cancel: impl Future<Output = ()>,
) -> Result<(), String> {
    tokio::pin!(command);
    // 同时就绪时优先采纳原生命令结果，避免对已完成的任务发出取消请求。
    let reason = tokio::select! {
        biased;
        result = &mut command => return result.map_err(|error| error.message(None)),
        _ = unload.cancelled() => "插件停用",
        _ = sleep_until(deadline) => "超过 5 分钟",
    };
    // 取消是协作式的。原生命令可能已经提交结果，必须等它结束再释放任务。
    cancel.await;
    command.await.map_err(|error| error.message(Some(reason)))
}

impl CompactError {
    fn message(self, reason: Option<&str>) -> String {
        match self {
            Self::Native(message) => message,
            Self::Interrupted => match reason {
                Some(reason) => format!("{reason}，已请求中止。请确认会话状态后再试。"),
                None => "压缩异常，请查看原生命令记录。".into(),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::oneshot;

    #[tokio::test(start_paused = true)]
    async fn deadline_aborts_once_then_waits_for_native_settlement() {
        let start = Instant::now();
        let (tx, rx) = oneshot::channel();
        let result = wait(
            async { rx.await.unwrap() },
            &CancellationToken::new(),
            start + TIMEOUT,
            async {
                assert_eq!(start.elapsed(), Duration::from_secs(300));
                tx.send(Err(CompactError::Interrupted)).unwrap();
            },
        )
        .await;
        assert!(result.unwrap_err().contains("5 分钟"));
    }

    #[tokio::test(start_paused = true)]
    async fn unload_wins_timeout_but_native_result_is_final() {
        let unload = CancellationToken::new();
        unload.cancel();
        for (outcome, expected) in [
            (Ok(()), Ok(())),
            (
                Err(CompactError::Native("引擎忙".into())),
                Err("引擎忙".into()),
            ),
        ] {
            let command = async {
                tokio::task::yield_now().await;
                outcome
            };
            let result = wait(command, &unload, Instant::now(), async {}).await;
            assert_eq!(result, expected);
        }
        let result = wait(
            async {
                tokio::task::yield_now().await;
                Err(CompactError::Interrupted)
            },
            &unload,
            Instant::now(),
            async {},
        )
        .await;
        assert!(result.unwrap_err().contains("插件停用"));
    }

    #[tokio::test]
    async fn ready_command_is_not_cancelled() {
        let unload = CancellationToken::new();
        unload.cancel();
        let result = wait(
            async { Err(CompactError::Interrupted) },
            &unload,
            Instant::now(),
            async { panic!("已完成的命令不应取消") },
        )
        .await;
        assert_eq!(result.unwrap_err(), "压缩异常，请查看原生命令记录。");
    }
}
