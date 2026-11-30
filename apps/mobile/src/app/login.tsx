import { useState } from "react";
import { KeyboardAvoidingView, Platform, Text, TextInput, View } from "react-native";
import { supabase } from "../lib/supabase";
import { Button, styles } from "../lib/ui";

// 이메일로 받은 6자리 코드로 로그인
export default function Login() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function sendCode() {
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError("이메일 주소를 확인해 주세요");
    setBusy(true);
    const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    setBusy(false);
    if (error) return setError(error.message);
    setSent(true);
  }

  async function verify() {
    setError(null);
    if (!/^\d{6}$/.test(code)) return setError("6자리 코드를 입력해 주세요");
    setBusy(true);
    const { error } = await supabase.auth.verifyOtp({ email, token: code, type: "email" });
    setBusy(false);
    if (error) setError(error.message);
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={[styles.screen, { justifyContent: "center" }]}>
      <View style={styles.content}>
        <Text style={styles.h1}>Beyond Habit</Text>
        <Text style={styles.muted}>스스로 건 약속을 매일 지키는 곳</Text>
        <TextInput
          style={styles.input}
          placeholder="이메일"
          autoCapitalize="none"
          keyboardType="email-address"
          value={email}
          onChangeText={setEmail}
          editable={!sent}
        />
        {sent && (
          <TextInput style={styles.input} placeholder="받은 6자리 코드" keyboardType="number-pad" maxLength={6} value={code} onChangeText={setCode} />
        )}
        {error && <Text style={styles.error}>{error}</Text>}
        {sent ? <Button title="로그인" onPress={verify} disabled={busy} /> : <Button title="코드 받기" onPress={sendCode} disabled={busy} />}
        {sent && <Button title="이메일 다시 입력" kind="ghost" onPress={() => { setSent(false); setCode(""); }} />}
      </View>
    </KeyboardAvoidingView>
  );
}
