import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { isSubscribed } from "../lib/subscription";
import { supabase } from "../lib/supabase";
import { Button, Card, colors, styles } from "../lib/ui";

type Witness = { id: string; name: string; email: string; status: string };
const STATUS_LABEL: Record<string, string> = { invited: "수락 대기", accepted: "수락함", declined: "거절함", revoked: "그만둠" };

// 증인 관리: 초대만 할 수 있고, 수락·거절·그만두기는 증인 본인만 할 수 있다
export default function Witnesses() {
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [list, setList] = useState<Witness[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setSubscribed(await isSubscribed());
    const { data } = await supabase.from("witnesses").select("id, name, email, status").order("invited_at", { ascending: false });
    setList((data ?? []) as Witness[]);
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function invite() {
    setMessage(null);
    if (!name.trim() || !email.trim() || !ownerName.trim()) return setMessage("증인 이름, 이메일, 내 이름을 모두 적어 주세요");
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("invite-witness", { body: { name, email, ownerName } });
    setBusy(false);
    if (error || !data?.ok) return setMessage(data?.message ?? error?.message ?? "초대하지 못했어요");
    setName("");
    setEmail("");
    setMessage("초대 메일을 보냈어요. 상대가 수락하면 약속에 증인으로 고를 수 있어요.");
    load();
  }

  if (subscribed === false) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
        <Text style={styles.h1}>증인 메일</Text>
        <Card>
          <Text style={styles.body}>구독 회원 전용 기능이에요.</Text>
          <Text style={styles.muted}>약속을 지키지 못한 날, 부담스러운 상대(상사, 부모님, 멘토 등)에게 내가 미리 써 둔 메일이 자동으로 가요. 상대가 증인 초대를 수락해야만 보내져요.</Text>
        </Card>
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.h1}>증인 메일</Text>
      <Text style={styles.muted}>상대가 수락해야만 증인이 돼요. 수락·거절·그만두기는 증인만 할 수 있고, 증인은 하루 최대 한 통만 받아요.</Text>

      <Card>
        <Text style={styles.h2}>증인 초대하기</Text>
        <TextInput style={styles.input} placeholder="증인 이름 (예: 김 팀장님)" value={name} onChangeText={setName} maxLength={30} />
        <TextInput style={styles.input} placeholder="증인 이메일" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} />
        <TextInput style={styles.input} placeholder="초대 메일에 보일 내 이름" value={ownerName} onChangeText={setOwnerName} maxLength={30} />
        <Button title={busy ? "보내는 중…" : "초대 메일 보내기"} onPress={invite} disabled={busy} />
      </Card>
      {message && <Text style={styles.body}>{message}</Text>}

      <Text style={styles.h2}>내 증인</Text>
      {list.length === 0 && <Text style={styles.muted}>아직 초대한 증인이 없어요.</Text>}
      {list.map((w) => (
        <View key={w.id} style={[styles.row, { justifyContent: "space-between", paddingVertical: 8, borderBottomWidth: 1, borderColor: colors.line }]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.body}>{w.name}</Text>
            <Text style={styles.muted}>{w.email}</Text>
          </View>
          <Text style={{ color: w.status === "accepted" ? colors.success : colors.muted, fontWeight: "600" }}>{STATUS_LABEL[w.status] ?? w.status}</Text>
        </View>
      ))}
    </ScrollView>
  );
}
