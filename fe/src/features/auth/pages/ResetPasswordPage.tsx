import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { authApi } from "../api/authApi";
import { getErrorMessage } from "../store/SessionContext";
import type { ResetPasswordRequest } from "../types";

interface FeedbackMessage {
  type: "error" | "success";
  text: string;
}

export default function ResetPasswordPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const emailFromUrl = searchParams.get("email") || "";
  const tokenFromUrl = searchParams.get("token") || "";
  const sentFromUrl = searchParams.get("sent") === "1";

  const [email, setEmail] = useState(emailFromUrl);
  const [tokenOrOtp, setTokenOrOtp] = useState(tokenFromUrl);
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [feedback, setFeedback] = useState<FeedbackMessage | null>(
    sentFromUrl
      ? {
          type: "success",
          text: "Nếu địa chỉ email tồn tại trong hệ thống, mã xác thực OTP 6 chữ số đã được gửi tới hộp thư của bạn (hiệu lực 15 phút). Vui lòng kiểm tra hộp thư đến hoặc thư rác (Spam).",
        }
      : null,
  );
  const [isResetComplete, setIsResetComplete] = useState(false);
  const [resendCooldown, setResendCooldown] = useState<number>(
    sentFromUrl ? 60 : 0,
  );

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  const resendOtpMutation = useMutation({
    meta: { skipGlobalErrorToast: true },
    mutationFn: (targetEmail: string) => authApi.forgotPassword(targetEmail),
    onSuccess: (res) => {
      setResendCooldown(60);
      setFeedback({
        type: "success",
        text:
          res?.data?.message ||
          res?.message ||
          "Đã gửi lại mã xác thực OTP 6 chữ số tới hộp thư email của bạn.",
      });
    },
    onError: (err: unknown) => {
      setFeedback({
        type: "error",
        text: getErrorMessage(err),
      });
    },
  });

  const resetPasswordMutation = useMutation({
    meta: { skipGlobalErrorToast: true },
    mutationFn: (payload: ResetPasswordRequest) =>
      authApi.resetPassword(payload),
    onSuccess: (res) => {
      setIsResetComplete(true);
      setFeedback({
        type: "success",
        text:
          res?.message ||
          "Đặt lại mật khẩu thành công. Bạn có thể đăng nhập bằng mật khẩu mới.",
      });
    },
    onError: (err: unknown) => {
      setFeedback({
        type: "error",
        text: getErrorMessage(err),
      });
    },
  });

  const handleResendOtp = () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setFeedback({
        type: "error",
        text: "Vui lòng nhập địa chỉ email tài khoản để nhận mã OTP.",
      });
      return;
    }
    setFeedback(null);
    resendOtpMutation.mutate(trimmedEmail);
  };

  const handleResetSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    if (!email.trim() || !tokenOrOtp.trim()) {
      setFeedback({
        type: "error",
        text: "Vui lòng nhập đầy đủ Email tài khoản và Mã xác thực OTP 6 chữ số.",
      });
      return;
    }

    if (!newPassword.trim() || !confirmNewPassword.trim()) {
      setFeedback({
        type: "error",
        text: "Vui lòng nhập Mật khẩu mới và Xác nhận mật khẩu.",
      });
      return;
    }

    if (newPassword !== confirmNewPassword) {
      setFeedback({
        type: "error",
        text: "Mật khẩu mới và mật khẩu xác nhận không khớp.",
      });
      return;
    }

    setFeedback(null);
    resetPasswordMutation.mutate({
      email: email.trim(),
      tokenOrOtp: tokenOrOtp.trim(),
      newPassword,
      confirmNewPassword,
    });
  };

  return (
    <div className="min-h-screen w-full bg-[#F8FAFC] flex items-center justify-center p-4 relative select-none">
      <div className="w-full max-w-[440px] bg-white rounded-2xl shadow-lg px-8 py-9 border border-slate-200">
        <div className="text-center mb-6">
          <div className="w-12 h-12 rounded-xl bg-blue-600 text-white font-extrabold text-xl flex items-center justify-center mx-auto mb-3 shadow-xs">
            W
          </div>
          <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
            Đặt lại mật khẩu tài khoản
          </h1>
        </div>

        {feedback && (
          <div
            className={`mb-5 px-4 py-3 rounded-lg text-sm font-medium whitespace-pre-line ${
              feedback.type === "error"
                ? "bg-rose-50 text-rose-700 border border-rose-200"
                : "bg-emerald-50 text-emerald-700 border border-emerald-200"
            }`}
          >
            {feedback.text}
          </div>
        )}

        {isResetComplete ? (
          <div className="space-y-4">
            <button
              type="button"
              onClick={() => navigate("/login")}
              className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition-colors cursor-pointer"
            >
              Quay lại trang đăng nhập
            </button>
          </div>
        ) : (
          <form onSubmit={handleResetSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="reset-email-input"
                className="block text-sm font-medium text-slate-700 mb-1.5"
              >
                Email tài khoản
              </label>
              <input
                id="reset-email-input"
                type="email"
                value={email}
                readOnly={Boolean(emailFromUrl)}
                onChange={(e) => setEmail(e.target.value)}
                className={`w-full px-3.5 py-2.5 text-sm text-slate-800 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                  emailFromUrl
                    ? "bg-slate-100 text-slate-600 cursor-not-allowed"
                    : "bg-white"
                }`}
              />
            </div>

            {!tokenFromUrl && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="reset-token-input"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Mã xác thực OTP (6 chữ số)
                  </label>
                  <button
                    type="button"
                    onClick={handleResendOtp}
                    disabled={
                      resendCooldown > 0 || resendOtpMutation.isPending
                    }
                    className="text-xs font-semibold text-blue-600 hover:text-blue-700 disabled:text-slate-400 disabled:no-underline hover:underline cursor-pointer disabled:cursor-not-allowed"
                  >
                    {resendOtpMutation.isPending
                      ? "Đang gửi lại..."
                      : resendCooldown > 0
                        ? `Gửi lại mã (${resendCooldown}s)`
                        : "Gửi lại mã OTP"}
                  </button>
                </div>
                <input
                  id="reset-token-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus={Boolean(emailFromUrl)}
                  value={tokenOrOtp}
                  onChange={(e) => setTokenOrOtp(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm font-mono tracking-widest text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="new-password-input"
                className="block text-sm font-medium text-slate-700 mb-1.5"
              >
                Mật khẩu mới
              </label>
              <input
                id="new-password-input"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label
                htmlFor="confirm-password-input"
                className="block text-sm font-medium text-slate-700 mb-1.5"
              >
                Xác nhận mật khẩu mới
              </label>
              <input
                id="confirm-password-input"
                type="password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm text-slate-800 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={resetPasswordMutation.isPending}
                className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {resetPasswordMutation.isPending && (
                  <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                )}
                {resetPasswordMutation.isPending
                  ? "Đang cập nhật mật khẩu..."
                  : "Xác nhận đổi mật khẩu"}
              </button>
            </div>

            <div className="text-center pt-1">
              <button
                type="button"
                onClick={() => navigate("/login")}
                className="text-xs font-semibold text-blue-600 hover:text-blue-700 hover:underline cursor-pointer"
              >
                ← Quay lại đăng nhập
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
