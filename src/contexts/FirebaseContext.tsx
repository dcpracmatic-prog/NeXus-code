import React, { createContext, useContext, useState, useEffect } from "react";
import { onAuthStateChanged, User } from "firebase/auth";
import {
  auth,
  signInWithGoogleFirebase,
  signInWithEmailFirebase,
  registerWithEmailFirebase,
  sendPasswordResetFirebase,
  resendVerificationEmailFirebase,
  reloadCurrentUserFirebase,
  signOutFirebase,
  testConnection,
} from "../services/firebase";

interface FirebaseContextValue {
  user: User | null;
  authReady: boolean;
  signingIn: boolean;
  emailVerified: boolean;
  connectionStatus: "checking" | "connected" | "offline";
  signIn: () => Promise<User | null>;
  signInWithEmail: (email: string, password: string) => Promise<User>;
  registerWithEmail: (email: string, password: string, displayName?: string) => Promise<User>;
  sendPasswordReset: (email: string) => Promise<void>;
  resendVerification: () => Promise<void>;
  refreshUser: () => Promise<User | null>;
  signOut: () => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue>({
  user: null,
  authReady: false,
  signingIn: false,
  emailVerified: false,
  connectionStatus: "checking",
  signIn: async () => null,
  signInWithEmail: async () => {
    throw new Error("Contexto no inicializado");
  },
  registerWithEmail: async () => {
    throw new Error("Contexto no inicializado");
  },
  sendPasswordReset: async () => {},
  resendVerification: async () => {},
  refreshUser: async () => null,
  signOut: async () => {},
});

export const useFirebase = () => useContext(FirebaseContext);

export const FirebaseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<"checking" | "connected" | "offline">("checking");

  useEffect(() => {
    testConnection().then((status) => {
      setConnectionStatus(status === "offline" ? "offline" : "connected");
    });

    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
    });

    return () => unsubscribe();
  }, []);

  const signIn = async (): Promise<User | null> => {
    setSigningIn(true);
    try {
      return await signInWithGoogleFirebase();
    } finally {
      setSigningIn(false);
    }
  };

  const signInWithEmail = async (email: string, password: string): Promise<User> => {
    setSigningIn(true);
    try {
      return await signInWithEmailFirebase(email, password);
    } finally {
      setSigningIn(false);
    }
  };

  const registerWithEmail = async (
    email: string,
    password: string,
    displayName?: string
  ): Promise<User> => {
    setSigningIn(true);
    try {
      const created = await registerWithEmailFirebase(email, password, displayName);
      setUser(auth.currentUser);
      return created;
    } finally {
      setSigningIn(false);
    }
  };

  const sendPasswordReset = async (email: string): Promise<void> => {
    await sendPasswordResetFirebase(email);
  };

  const resendVerification = async (): Promise<void> => {
    await resendVerificationEmailFirebase();
  };

  const refreshUser = async (): Promise<User | null> => {
    const reloaded = await reloadCurrentUserFirebase();
    if (reloaded) {
      // Trigger shallow state update with current auth user
      setUser({ ...reloaded } as User);
    }
    return reloaded;
  };

  const signOut = async () => {
    await signOutFirebase();
  };

  return (
    <FirebaseContext.Provider
      value={{
        user,
        authReady,
        signingIn,
        emailVerified: Boolean(user?.emailVerified),
        connectionStatus,
        signIn,
        signInWithEmail,
        registerWithEmail,
        sendPasswordReset,
        resendVerification,
        refreshUser,
        signOut,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
};
