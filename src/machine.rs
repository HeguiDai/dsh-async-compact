use serde::{Deserialize, Serialize};

const LIMIT_MS: u32 = 300_000;
const NATIVE_ID: &str = "@deepseek-ai/dsh-command-compact";
pub const COMMAND: &str = "compact";

#[derive(Default)]
pub struct Job {
    running: Option<Running>,
}

struct Running {
    started: f64,
    stop: Option<Reason>,
}

#[derive(Deserialize, Clone, Copy)]
pub enum Reason {
    Timeout,
    Unload,
}

impl Reason {
    fn label(self) -> &'static str {
        match self {
            Self::Timeout => "超过 5 分钟",
            Self::Unload => "插件停用",
        }
    }
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Success,
    Error,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Reply {
    pub kind: Kind,
    #[serde(default)]
    pub text: String,
}

fn ok(text: impl Into<String>) -> Reply {
    Reply {
        kind: Kind::Success,
        text: text.into(),
    }
}
fn fail(text: impl Into<String>) -> Reply {
    Reply {
        kind: Kind::Error,
        text: text.into(),
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Launch {
    pub line: String,
    pub timeout: u32,
}

#[derive(Serialize)]
pub struct Submission {
    pub launch: Option<Launch>,
    pub reply: Reply,
}

impl Job {
    // Only guard this instance. DSH arbitrates access across submissions.
    pub fn start(
        &mut self,
        closing: bool,
        aborted: bool,
        definition_id: Option<&str>,
        now: f64,
    ) -> Submission {
        let error = if closing || aborted {
            "未提交后台压缩。"
        } else if self.running.is_some() {
            "任务已启动。"
        } else if definition_id != Some(NATIVE_ID) {
            "当前预设没有可用的原生 /compact，未执行。"
        } else {
            self.running = Some(Running {
                started: now,
                stop: None,
            });
            return Submission {
                launch: Some(Launch {
                    line: format!("/{COMMAND}"),
                    timeout: LIMIT_MS,
                }),
                reply: ok("已开始后台压缩，结果将在会话中显示。"),
            };
        };
        Submission {
            launch: None,
            reply: fail(error),
        }
    }

    /// True only when the host should abort the command.
    pub fn stop(&mut self, reason: Reason) -> bool {
        let Some(run) = &mut self.running else {
            return false;
        };
        if run.stop.is_some() {
            return false;
        }
        run.stop = Some(reason);
        true
    }

    pub fn finish(&mut self, result: Option<Reply>, now: f64) -> Reply {
        let Some(Running { started, stop }) = self.running.take() else {
            return fail("没有运行中的任务。");
        };
        match result {
            Some(Reply {
                kind: Kind::Success,
                text,
            }) => {
                let summary = if text.is_empty() {
                    "压缩结束"
                } else {
                    &text
                };
                let elapsed = (now - started).max(0.0) / 1000.0;
                ok(format!("{summary}（{elapsed:.1} 秒）"))
            }
            Some(reply) if !reply.text.is_empty() => reply,
            _ => match stop {
                Some(reason) => fail(format!(
                    "{}，已请求中止。请确认会话状态后再试。",
                    reason.label()
                )),
                None => fail("压缩异常，请查看原生命令记录。"),
            },
        }
    }
}

impl Reply {
    pub fn into_warning(self) -> Option<String> {
        (self.kind == Kind::Error).then_some(self.text)
    }
}
