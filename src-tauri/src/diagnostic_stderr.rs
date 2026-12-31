use std::{fmt, io::Write};

pub(crate) fn write_line(mut sink: impl Write, args: fmt::Arguments<'_>) {
  let mut line = crate::observability::sanitize_diagnostic_text(&args.to_string());
  line.push('\n');
  // A failed diagnostic must not interrupt the caller or trigger a retry.
  let _ = sink.write_all(line.as_bytes());
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io;

  #[test]
  fn closed_stderr_pipe_does_not_interrupt_the_caller() {
    struct ClosedPipe(usize);
    impl Write for ClosedPipe {
      fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        self.0 += 1;
        Err(io::ErrorKind::BrokenPipe.into())
      }
      fn flush(&mut self) -> io::Result<()> { Ok(()) }
    }

    let mut pipe = ClosedPipe(0);
    write_line(&mut pipe, format_args!("[muse-stream] text_len={}", 42));
    assert_eq!(pipe.0, 1);
  }

  #[test]
  fn redirected_stderr_preserves_output_and_redacts_credentials() {
    let mut output = Vec::new();
    let status = 200;
    write_line(&mut output, format_args!("连接成功 HTTP {status}"));
    write_line(&mut output, format_args!("Authorization: Bearer {}", "test-only"));
    assert_eq!(String::from_utf8(output).unwrap(),
      "连接成功 HTTP 200\nAuthorization: <REDACTED_HEADER>\n");
  }
}
