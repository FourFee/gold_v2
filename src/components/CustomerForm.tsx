import { useMemo } from "react";
import { Grid, TextField, Button, Stack } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { makeG } from "../utils/dashboardTokens";
import { validateThaiId } from "../utils/validateThaiId";

export interface CustomerFields {
  firstname: string;
  lastname: string;
  idcard: string;
  address: string;
  phone: string;
}

interface Props {
  values: CustomerFields;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onReadCard: () => void;
  onClear: () => void;
  inputSx?: object;
  actionButtons?: React.ReactNode;
}

export default function CustomerForm({ values, onChange, onReadCard, onClear, inputSx: inputSxProp, actionButtons }: Props) {
  const G = makeG(useTheme());
  // ค่าเริ่มต้น = สไตล์เดียวกับหน้าซื้อขายทองแท่ง (ช่องมุมโค้ง ขอบครีม โฟกัสสีน้ำเงิน)
  const inputSx = inputSxProp ?? {
    '& .MuiOutlinedInput-root': {
      borderRadius: '10px',
      '& fieldset': { borderColor: G.border },
      '&:hover fieldset': { borderColor: G.accent },
      '&.Mui-focused fieldset': { borderColor: G.accent },
    },
    '& .MuiInputLabel-root.Mui-focused': { color: G.accent },
  };
  const btnSx = { borderRadius: '10px', borderColor: G.border, color: G.textSub, minHeight: 44 };

  const idcardError = useMemo(() => {
    const v = values.idcard.trim();
    if (/^\d{13}$/.test(v) && !validateThaiId(v)) return "เลขบัตรประชาชนไม่ถูกต้อง";
    return "";
  }, [values.idcard]);

  return (
    <>
      {actionButtons ?? (
        <Grid item xs={12}>
          <Stack direction="row" spacing={1.5}>
            <Button variant="outlined" onClick={onReadCard}
              sx={{ ...btnSx, '&:hover': { borderColor: G.accent, color: G.accent } }}>
              📥 อ่านบัตรประชาชน
            </Button>
            <Button variant="outlined" onClick={onClear}
              sx={{ ...btnSx, '&:hover': { borderColor: G.danger, color: G.danger } }}>
              🧹 เคลียร์ฟอร์ม
            </Button>
          </Stack>
        </Grid>
      )}
      <Grid item xs={12} md={6}>
        <TextField fullWidth label="ชื่อ" name="firstname" value={values.firstname} onChange={onChange} sx={inputSx} />
      </Grid>
      <Grid item xs={12} md={6}>
        <TextField fullWidth label="นามสกุล" name="lastname" value={values.lastname} onChange={onChange} sx={inputSx} />
      </Grid>
      <Grid item xs={12} md={6}>
        <TextField
          fullWidth label="เลขบัตรประชาชน / Passport" name="idcard" value={values.idcard} onChange={onChange}
          error={!!idcardError} helperText={idcardError || " "}
          inputProps={{ maxLength: 20 }} sx={inputSx}
        />
      </Grid>
      <Grid item xs={12} md={6}>
        <TextField fullWidth label="เบอร์โทรศัพท์" name="phone" value={values.phone} onChange={onChange} sx={inputSx} />
      </Grid>
      <Grid item xs={12}>
        <TextField fullWidth label="ที่อยู่" name="address" value={values.address} onChange={onChange} sx={inputSx} />
      </Grid>
    </>
  );
}
