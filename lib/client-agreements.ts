export const CLIENT_AGREEMENTS_VERSION = "2026-12-08-v1";
export const CLIENT_PRIVACY_UPDATED_ON = "2026-12-08";
export const CLIENT_AGREEMENTS_PATH = "/signup/identity?status=agreements-required";

export function acceptedClientAgreements(form: FormData) {
  return form.get("clientAgreementsVersion") === CLIENT_AGREEMENTS_VERSION
    && form.get("acceptClientWaiver") === "yes"
    && form.get("acceptClientPrivacy") === "yes";
}
