mod runtime;

use napi::{
    Env,
    bindgen_prelude::{Either, Function, Promise, PromiseRaw, Undefined},
    threadsafe_function::ThreadsafeFunction,
};
use napi_derive::napi;
use runtime::CompactError;
use tokio::time::Instant;
use tokio_util::{sync::CancellationToken, task::TaskTracker};

const COMMAND: &str = "compact";
const NATIVE_ID: &str = "@deepseek-ai/dsh-command-compact";

#[napi]
#[derive(Default)]
pub struct CompactHost {
    unload: CancellationToken,
    tasks: TaskTracker,
}

#[napi]
impl CompactHost {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    #[napi(getter)]
    pub fn command(&self) -> &'static str {
        COMMAND
    }

    #[napi(getter)]
    pub fn active(&self) -> u32 {
        self.tasks.len() as u32
    }

    #[napi]
    pub fn submit(
        &self,
        aborted: bool,
        definition_id: Option<String>,
        execute: Function<'_, String, Promise<Either<Undefined, String>>>,
        abort: ThreadsafeFunction<(), ()>,
        warn: ThreadsafeFunction<String, ()>,
    ) -> napi::Result<()> {
        validate_submission(self.tasks.is_closed(), aborted, definition_id.as_deref())
            .map_err(|reason| napi::Error::new(napi::Status::Cancelled, reason))?;

        // 在 JS 线程调用原生命令前登记任务，避免停用时漏等尚未调度的任务。
        let guard = self.tasks.token();
        let unload = self.unload.clone();
        let deadline = Instant::now() + runtime::TIMEOUT;
        let pending = execute.call(format!("/{COMMAND}"));
        napi::bindgen_prelude::spawn(async move {
            let _guard = guard;
            // 只采信回调明确返回的错误文本，不把桥接异常当作命令结果。
            let command = async {
                let promise = pending.map_err(|_| CompactError::Interrupted)?;
                match promise.await {
                    Ok(Either::A(())) => Ok(()),
                    Ok(Either::B(message)) => Err(CompactError::Native(message)),
                    Err(_) => Err(CompactError::Interrupted),
                }
            };
            let cancel = async {
                let _ = abort.call_async(Ok(())).await;
            };
            if let Err(text) = runtime::wait(command, &unload, deadline, cancel).await {
                let _ = warn.call_async(Ok(text)).await;
            }
        });
        Ok(())
    }

    #[napi]
    pub fn shutdown<'a>(&self, env: &'a Env) -> napi::Result<PromiseRaw<'a, ()>> {
        // 返回 Promise 之前先同步拒绝新提交，再通知现有任务取消。
        self.tasks.close();
        self.unload.cancel();
        let tasks = self.tasks.clone();
        env.spawn_future(async move {
            tasks.wait().await;
            Ok(())
        })
    }
}

fn validate_submission(
    closing: bool,
    aborted: bool,
    definition_id: Option<&str>,
) -> Result<(), &'static str> {
    if closing || aborted {
        return Err("未提交后台压缩。");
    }
    if definition_id != Some(NATIVE_ID) {
        return Err("当前预设没有可用的原生 /compact，未执行。");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accept_live_requests_for_native_compact() {
        let id = Some("@deepseek-ai/dsh-command-compact");
        assert!(validate_submission(false, false, id).is_ok());
        assert!(validate_submission(true, false, id).is_err());
        assert!(validate_submission(false, true, id).is_err());
        assert!(validate_submission(false, false, None).is_err());
        assert!(validate_submission(false, false, Some("third-party")).is_err());
    }
}
