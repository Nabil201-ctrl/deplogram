package auth

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"strconv"
	"time"
)

func Middleware(secret string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/agent/v1/health" {
				next.ServeHTTP(w, r)
				return
			}
			ts := r.Header.Get("X-Timestamp")
			sig := r.Header.Get("X-Signature")
			if ts == "" || sig == "" {
				http.Error(w, `{"error":"missing auth"}`, http.StatusUnauthorized)
				return
			}
			n, err := strconv.ParseInt(ts, 10, 64)
			if err != nil || abs(time.Now().Unix()-n) > 300 {
				http.Error(w, `{"error":"stale timestamp"}`, http.StatusUnauthorized)
				return
			}
			body, _ := io.ReadAll(r.Body)
			r.Body = io.NopCloser(bytes.NewReader(body))
			mac := hmac.New(sha256.New, []byte(secret))
			mac.Write([]byte(ts + r.Method + r.URL.Path + string(body)))
			expected := hex.EncodeToString(mac.Sum(nil))
			if !hmac.Equal([]byte(expected), []byte(sig)) {
				http.Error(w, `{"error":"bad signature"}`, http.StatusUnauthorized)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func Sign(secret, ts, method, path, body string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(ts + method + path + body))
	return hex.EncodeToString(mac.Sum(nil))
}

func abs(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}
