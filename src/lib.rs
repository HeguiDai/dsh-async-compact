pub mod machine;

#[cfg(target_arch = "wasm32")]
mod bindings {
    use super::machine::{COMMAND, Job};
    use serde_wasm_bindgen::{from_value, to_value};
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    #[derive(Default)]
    pub struct CompactJob(Job);

    #[wasm_bindgen]
    impl CompactJob {
        #[wasm_bindgen(constructor)]
        pub fn new() -> Self {
            Self::default()
        }

        pub fn command() -> String {
            COMMAND.into()
        }

        pub fn start(
            &mut self,
            closing: bool,
            aborted: bool,
            definition_id: Option<String>,
            now: f64,
        ) -> Result<JsValue, JsValue> {
            Ok(to_value(&self.0.start(
                closing,
                aborted,
                definition_id.as_deref(),
                now,
            ))?)
        }

        pub fn stop(&mut self, reason: JsValue) -> Result<bool, JsValue> {
            Ok(self.0.stop(from_value(reason)?))
        }

        pub fn finish(&mut self, result: JsValue, now: f64) -> Result<Option<String>, JsValue> {
            Ok(self.0.finish(from_value(result)?, now).into_warning())
        }
    }
}
